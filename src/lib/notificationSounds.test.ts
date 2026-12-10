import { describe, expect, it } from "vitest";
import {
  DEFAULT_SOUND_BY_CATEGORY,
  SOUND_CATEGORIES,
  SOUND_LAB_STORAGE_KEY,
  isSoundLabEmail,
  readSoundOverrides,
  resolveNotificationSound,
  setSoundUserEmail,
  soundCategoryForNotice,
  writeSoundOverrides,
} from "./notificationSounds";

function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

describe("notificationSounds", () => {
  it("gates Sound Lab strictly to Jack and Ben BJM emails", () => {
    expect(isSoundLabEmail("jack@bjmdistributions.com")).toBe(true);
    expect(isSoundLabEmail("  BEN@BJMDISTRIBUTIONS.COM ")).toBe(true);
    expect(isSoundLabEmail("jackjohnm7@gmail.com")).toBe(false);
    expect(isSoundLabEmail("admin@otherorg.com")).toBe(false);
    expect(isSoundLabEmail("sales@bjmdistributions.com")).toBe(false);
    expect(isSoundLabEmail("")).toBe(false);
    expect(isSoundLabEmail(null)).toBe(false);
    expect(isSoundLabEmail(undefined)).toBe(false);
  });

  it("maps notice kinds to the right sound category", () => {
    expect(soundCategoryForNotice({ kind: "deal_complete", payload_json: "{}" })).toBe("money");
    expect(soundCategoryForNotice({ kind: "deal_milestone", payload_json: "{}" })).toBe("money");
    expect(soundCategoryForNotice({ kind: "bank_txn", payload_json: JSON.stringify({ money_in: true, rail: "wire" }) })).toBe("money");
    expect(soundCategoryForNotice({ kind: "bank_txn", payload_json: JSON.stringify({ money_in: true, rail: "zelle" }) })).toBe("money");
    expect(soundCategoryForNotice({ kind: "bank_txn", payload_json: JSON.stringify({ money_in: false, rail: "wire" }) })).toBe("general");
    expect(soundCategoryForNotice({ kind: "bill_overdue", payload_json: "{}" })).toBe("urgent");
    expect(soundCategoryForNotice({ kind: "carrier_overdue", payload_json: "{}" })).toBe("urgent");
    expect(soundCategoryForNotice({ kind: "logistics_pay_due", payload_json: "{}" })).toBe("urgent");
    expect(soundCategoryForNotice({ kind: "call_urgent", payload_json: "{}" })).toBe("urgent");
    expect(soundCategoryForNotice({ kind: "logistics_quote", payload_json: "{}" })).toBe("general");
    expect(soundCategoryForNotice({ kind: "plan_due", payload_json: "{}" })).toBe("general");
  });

  it("only applies Sound Lab overrides for Jack and Ben, ignoring them for everyone else", () => {
    const store = memStore();
    writeSoundOverrides(store, { money: "ecliptr-money-coin.wav", urgent: "ecliptr-urgent-sonar.wav" });

    // Jack & Ben get their picked overrides
    expect(resolveNotificationSound("money", store, "jack@bjmdistributions.com")).toBe("ecliptr-money-coin.wav");
    expect(resolveNotificationSound("urgent", store, "ben@bjmdistributions.com")).toBe("ecliptr-urgent-sonar.wav");
    expect(resolveNotificationSound("message", store, "jack@bjmdistributions.com")).toBe(DEFAULT_SOUND_BY_CATEGORY.message);

    // Other accounts on the same machine always get defaults
    expect(resolveNotificationSound("money", store, "teammate@bjmdistributions.com")).toBe(DEFAULT_SOUND_BY_CATEGORY.money);
    expect(resolveNotificationSound("urgent", store, "owner@otherorg.com")).toBe(DEFAULT_SOUND_BY_CATEGORY.urgent);

    // Active user email fallback works cleanly
    setSoundUserEmail("jack@bjmdistributions.com");
    expect(resolveNotificationSound("money", store)).toBe("ecliptr-money-coin.wav");
    setSoundUserEmail("other@otherorg.com");
    expect(resolveNotificationSound("money", store)).toBe(DEFAULT_SOUND_BY_CATEGORY.money);
    setSoundUserEmail(null);
  });

  it("ignores unknown sound ids in storage and clears storage when reset to defaults", () => {
    const store = memStore();
    store.setItem(SOUND_LAB_STORAGE_KEY, JSON.stringify({ money: "../../etc/passwd", urgent: "ecliptr-urgent-sonar.wav" }));
    expect(readSoundOverrides(store)).toEqual({ urgent: "ecliptr-urgent-sonar.wav" });

    writeSoundOverrides(store, { money: DEFAULT_SOUND_BY_CATEGORY.money });
    expect(store.getItem(SOUND_LAB_STORAGE_KEY)).toBeNull();
  });

  it("defines default sounds that exist in each category's options list", () => {
    for (const cat of SOUND_CATEGORIES) {
      expect(cat.options.some((o) => o.id === cat.defaultSound)).toBe(true);
      expect(DEFAULT_SOUND_BY_CATEGORY[cat.id]).toBe(cat.defaultSound);
    }
  });
});
