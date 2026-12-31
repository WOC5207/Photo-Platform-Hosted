import type { ReactNode } from "react";
import { getMessages } from "next-intl/server";
import type en from "../../messages/en.json";
import type zh from "../../messages/zh.json";
import AdditionalMessages from "./AdditionalMessages";

type Namespace = keyof typeof en & keyof typeof zh;

// Scope only the strings used by client components. Server translations still
// see the complete catalog, including the platform's custom wording.
async function select(names: Namespace[]) {
  const messages = await getMessages();
  return Object.fromEntries(names.map((name) => [name, messages[name]]));
}

export function getPublicMessages() {
  return select([
    "common", "languageSwitcher", "home", "directory", "gallery", "album3d",
    "auth", "admin", "booking", "lotteryEntry"
  ]);
}

function withMessages(...names: Namespace[]) {
  return async function SectionLayout({ children }: { children: ReactNode }) {
    return <AdditionalMessages messages={await select(names)}>{children}</AdditionalMessages>;
  };
}

export const EquipmentMessages = withMessages("equipment", "equipmentScan");
export const CreatorMessages = withMessages("cosplan", "sharingPosters");
export const PlatformMessages = withMessages("adminSite", "adminTheme", "adminModeration", "adminNotifications");
export const WorkspaceMessages = withMessages(
  "account", "adminBookings", "adminCredits", "adminEvents", "adminLottery",
  "adminSite", "adminStorage", "equipment", "equipmentQrPrint", "equipmentScan",
  "eventWorkspace", "photoWizard", "preparation", "register", "setup", "sharingPosters", "tour"
);
