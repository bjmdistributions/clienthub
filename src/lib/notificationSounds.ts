import type { LeadNotification } from "./api";
import { chimes } from "./notices";

export type SoundCategory = "money" | "urgent" | "message" | "general";

export interface SoundOption {
  /** Bundled WAV filename in src-tauri/assets, or "system" (OS default only) / "mute". */
  id: string;
  label: string;
  hint: string;
}

export interface SoundCategoryMeta {
  id: SoundCategory;
  label: string;
  description: string;
  defaultSound: string;
  options: readonly SoundOption[];
}

/**
 * Dev-only Sound Lab access list. Strictly Jack & Ben's BJM Distributions emails —
 * never role-based or org-based so no other account or organization can see or use it.
 */
export const SOUND_LAB_EMAILS: readonly string[] = [
  "jack@bjmdistributions.com",
  "ben@bjmdistributions.com",
];

export function isSoundLabEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return SOUND_LAB_EMAILS.includes(email.trim().toLowerCase());
}

export const SOUND_CATEGORIES: readonly SoundCategoryMeta[] = [
  {
    id: "money",
    label: "Money in & completed deals",
    description: "Deals completed, milestones, and incoming wire or Zelle deposits.",
    defaultSound: "ecliptr-money.wav",
    options: [
      { id: "ecliptr-money.wav", label: "Cha-Ching (Default)", hint: "Crisp modern register latch + shimmering metallic bell" },
      { id: "ecliptr-money-coin.wav", label: "Bright Coin Glint", hint: "Clean triple ascending metallic coin shimmer" },
      { id: "ecliptr-money-vault.wav", label: "Glass Vault", hint: "Warm fintech chord bloom + high metallic sparkle" },
      { id: "system", label: "System default", hint: "OS notification sound only" },
    ],
  },
  {
    id: "urgent",
    label: "Urgent alerts",
    description: "Overdue bills, overdue carriers, logistics pay day, and urgent call requests.",
    defaultSound: "ecliptr-urgent.wav",
    options: [
      { id: "ecliptr-urgent.wav", label: "Crisp Double-Pulse (Default)", hint: "Authoritative two-tap metallic glass fourth" },
      { id: "ecliptr-urgent-sonar.wav", label: "Sonar Alert", hint: "Tight crystalline triple-pulse" },
      { id: "system", label: "System default", hint: "OS notification sound only" },
    ],
  },
  {
    id: "message",
    label: "Team messages",
    description: "Direct messages and team chat notifications in Members.",
    defaultSound: "ecliptr-message.wav",
    options: [
      { id: "ecliptr-message.wav", label: "Glass Pop (Default)", hint: "Light, snappy two-note conversational chime" },
      { id: "ecliptr-message-tap.wav", label: "Soft Pebble", hint: "Ultra-minimal single glass tap" },
      { id: "system", label: "System default", hint: "OS notification sound only" },
    ],
  },
  {
    id: "general",
    label: "General notices",
    description: "New leads, quotes, plans, approvals, and general Ecliptr updates.",
    defaultSound: "ecliptr-ping.wav",
    options: [
      { id: "ecliptr-ping.wav", label: "Ecliptr Ping (Default)", hint: "Clean crystalline signature brand tone" },
      { id: "ecliptr-ping-drop.wav", label: "Crystal Drop", hint: "Bright ascending two-note glass droplet" },
      { id: "system", label: "System default", hint: "OS notification sound only" },
    ],
  },
];

export const DEFAULT_SOUND_BY_CATEGORY: Record<SoundCategory, string> = {
  money: "ecliptr-money.wav",
  urgent: "ecliptr-urgent.wav",
  message: "ecliptr-message.wav",
  general: "ecliptr-ping.wav",
};

const VALID_OPTIONS_BY_CATEGORY: Record<SoundCategory, ReadonlySet<string>> = {
  money: new Set(SOUND_CATEGORIES[0].options.map((o) => o.id)),
  urgent: new Set(SOUND_CATEGORIES[1].options.map((o) => o.id)),
  message: new Set(SOUND_CATEGORIES[2].options.map((o) => o.id)),
  general: new Set(SOUND_CATEGORIES[3].options.map((o) => o.id)),
};

export const SOUND_LAB_STORAGE_KEY = "ecliptr_sound_lab_v1";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type SoundOverrides = Partial<Record<SoundCategory, string>>;

let activeUserEmail: string | null = null;

/** Track the currently signed-in user's email so Sound Lab overrides only apply to Jack & Ben. */
export function setSoundUserEmail(email: string | null | undefined): void {
  activeUserEmail = email ? email.trim().toLowerCase() : null;
}

const URGENT_KINDS = new Set(["bill_overdue", "carrier_overdue", "logistics_pay_due", "call_urgent"]);

/** Map a server notification to its Ecliptr sound category. */
export function soundCategoryForNotice(n: Pick<LeadNotification, "kind" | "payload_json">): SoundCategory {
  if (chimes(n)) return "money";
  if (URGENT_KINDS.has(n.kind)) return "urgent";
  return "general";
}

export function readSoundOverrides(store: Store | null | undefined): SoundOverrides {
  try {
    const raw = store?.getItem(SOUND_LAB_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: SoundOverrides = {};
    for (const cat of ["money", "urgent", "message", "general"] as SoundCategory[]) {
      const v = (parsed as Record<string, unknown>)[cat];
      if (typeof v === "string" && VALID_OPTIONS_BY_CATEGORY[cat].has(v)) {
        out[cat] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeSoundOverrides(store: Store | null | undefined, overrides: SoundOverrides): void {
  try {
    if (!store) return;
    const clean: SoundOverrides = {};
    for (const cat of ["money", "urgent", "message", "general"] as SoundCategory[]) {
      const v = overrides[cat];
      if (v && VALID_OPTIONS_BY_CATEGORY[cat].has(v) && v !== DEFAULT_SOUND_BY_CATEGORY[cat]) {
        clean[cat] = v;
      }
    }
    if (Object.keys(clean).length === 0) store.removeItem(SOUND_LAB_STORAGE_KEY);
    else store.setItem(SOUND_LAB_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    /* storage blocked */
  }
}

/**
 * Resolve which bundled sound filename (or "system") should play for a notification category.
 * Dev overrides stored via Sound Lab only take effect when the active user is Jack or Ben.
 */
export function resolveNotificationSound(
  category: SoundCategory,
  store?: Store | null,
  emailOverride?: string | null,
): string {
  const email = emailOverride !== undefined ? emailOverride : activeUserEmail;
  if (isSoundLabEmail(email)) {
    const s = store !== undefined ? store : (() => { try { return window.localStorage; } catch { return null; } })();
    const picked = readSoundOverrides(s)[category];
    if (picked) return picked;
  }
  return DEFAULT_SOUND_BY_CATEGORY[category];
}
