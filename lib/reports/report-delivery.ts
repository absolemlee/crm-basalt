// Delivery remains disabled pending a verified tenant-specific transport and recipient authorization.
import {scheduleTick} from "@/lib/report-boundary";
export const deliverScheduledReports=()=>scheduleTick();
