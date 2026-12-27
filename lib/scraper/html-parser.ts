import { JSDOM } from 'jsdom';
import { systemLogger } from "@/lib/logger";

export type ParsedHtmlData = {
  title: string;
  description: string;
  emails: string[];
  phones: string[];
  contacts: Array<{ name: string; title: string; email: string; phone: string; linkedin: string }>;
  socialLinks: { [key: string]: string };
  techStack: string[];
  internalLinks: string[];
  hrefList: string[];
  rawTextExcerpt: string;
  _techSnapshot?: { html?: string; scripts?: string[]; links?: string[] };
};

export function parseHtmlForBusinessData(html: string, url: string): ParsedHtmlData {
  const result: ParsedHtmlData = {
    title: "",
    description: "",
    emails: [],
    phones: [],
    contacts: [],
    socialLinks: {},
    techStack: [],
    internalLinks: [],
    hrefList: [],
    rawTextExcerpt: ""
  };

  let dom: JSDOM | undefined;
  try {
    // Default JSDOM options do not execute scripts or load resources.
    dom = new JSDOM(html);
    const doc = dom.window.document;

    // Basic Metadata
    result.title = doc.title.trim();
    result.description = doc.querySelector('meta[name="description"]')?.getAttribute('content') || "";

    // Cleanup useless tags to get clean text
    doc.querySelectorAll('script, style, noscript, iframe, svg, img, video, audio').forEach(el => el.remove());

    // Text Content
    const bodyText = doc.body?.textContent || '';
    // Normalize whitespace
    const cleanText = bodyText.replace(/\s+/g, ' ').trim();
    // Excerpt for AI
    result.rawTextExcerpt = cleanText.substring(0, 15000); // 15k char cap

    // Extract Contacts and Emails using heuristics
    const seenEmails = new Set<string>();
    
    // 1. Mailto links with context
    doc.querySelectorAll('a[href^="mailto:"]').forEach(el => {
      const href = el.getAttribute('href');
      if (!href) return;
      const email = href.replace('mailto:', '').split('?')[0].toLowerCase();
      if (!email || !email.includes('@') || seenEmails.has(email)) return;
      if (email.endsWith('.png') || email.endsWith('.jpg') || email.includes('example.com') || email.includes('email.com')) return;
      seenEmails.add(email);

      let name = "";
      let title = "";
      const parent = el.closest("li, div, p, td, article, section, figure, .team-member, [class*='card'], [class*='person'], [class*='member']");
      if (parent) {
        const heading = parent.querySelector("h1, h2, h3, h4, h5, strong, b, [class*='name']");
        if (heading) {
          const candidateName = (heading.textContent || "").trim();
          if (candidateName.length > 2 && candidateName.length < 60 && candidateName.split(" ").length >= 2) name = candidateName;
        }
        const titleEl = parent.querySelector("[class*='title'], [class*='role'], [class*='position'], small, .subtitle, em");
        if (titleEl) {
          const candidateTitle = (titleEl.textContent || "").trim();
          if (candidateTitle.length > 2 && candidateTitle.length < 80) title = candidateTitle;
        }
      }
      result.contacts.push({ name, title, email, phone: "", linkedin: "" });
    });

    // 2. Text emails
    const emailPattern = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi;
    const bodyEmailMatches: string[] = Array.from(cleanText.match(emailPattern) || []);
    for (const email of bodyEmailMatches) {
      const lower = email.toLowerCase();
      if (seenEmails.has(lower)) continue;
      if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.includes('example.com') || lower.includes('email.com') || lower.includes('@sentry') || lower.includes('@wix')) continue;
      seenEmails.add(lower);
      result.contacts.push({ name: "", title: "", email: lower, phone: "", linkedin: "" });
    }
    
    result.emails = Array.from(seenEmails).slice(0, 20);

    // Extract Phones
    const phonePatterns = [
      /(\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g,
      /\+\d{1,3}[-.\s]?\d{1,4}[-.\s]?\d{1,4}[-.\s]?\d{1,9}/g,
    ];
    const allPhones: string[] = [];
    for (const pattern of phonePatterns) {
      const matches = cleanText.match(pattern);
      if (matches) {
        matches.forEach(m => allPhones.push(m));
      }
    }
    result.phones = Array.from(new Set(allPhones)).slice(0, 10);

    // Extract Links (internal and social)
    let baseUrlObj;
    try {
      baseUrlObj = new URL(url);
    } catch {
      baseUrlObj = null;
    }

    doc.querySelectorAll('a[href]').forEach(el => {
      const href = el.getAttribute('href');
      if (!href) return;
      
      const lowerHref = href.toLowerCase();
      
      // Collect social links
      if (lowerHref.includes('linkedin.com/company/')) result.socialLinks.linkedin = href;
      else if (lowerHref.includes('twitter.com/') || lowerHref.includes('x.com/')) result.socialLinks.twitter = href;
      else if (lowerHref.includes('facebook.com/')) result.socialLinks.facebook = href;
      else if (lowerHref.includes('instagram.com/')) result.socialLinks.instagram = href;
      
      // Resolve absolute url
      try {
        if (baseUrlObj) {
          const absoluteUrl = new URL(href, baseUrlObj.toString()).toString();
          if (!result.hrefList.includes(absoluteUrl)) {
            result.hrefList.push(absoluteUrl);
            
            // Check if internal
            if (new URL(absoluteUrl).hostname === baseUrlObj.hostname) {
              result.internalLinks.push(absoluteUrl);
            }
          }
        }
      } catch {
        // ignore invalid URLs
      }
    });

  } catch (error) {
    systemLogger.error(`[HTML_PARSER] Failed down-parsing for ${url}:`, error);
  } finally {
    dom?.window.close();
  }

  return result;
}
