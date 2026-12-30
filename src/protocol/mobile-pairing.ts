export const mobilePairConfirmation = "compare-code-v1";

/** A display hint for paired devices only. Never use it to authorise a change. */
export function mobileDeviceLabel(id: string) {
  return id.slice(-8).toUpperCase();
}

export function mobilePairClaimMaterial(inviteId: string, peerKey: string) {
  return JSON.stringify([mobilePairConfirmation, inviteId, peerKey]);
}

export function mobilePairConfirmationCode(claimDigest: string) {
  return (Number.parseInt(claimDigest.slice(0, 12), 16) % 1_000_000).toString().padStart(6, "0");
}

/** Persist only after the person confirms and the host binds this exact claim. */
export function acceptPairing(input: {
  confirmed: boolean;
  paired?: boolean;
  localFingerprint: string;
  remoteFingerprint?: string;
  deviceId?: string;
  secret?: string;
  epoch?: number;
}) {
  if (!input.confirmed || input.paired !== true) return { persist: false as const };
  if (!input.remoteFingerprint || input.remoteFingerprint !== input.localFingerprint)
    return { persist: false as const, reason: "fingerprint" as const };
  if (!input.deviceId || !input.secret || !Number.isInteger(input.epoch))
    return { persist: false as const, reason: "incomplete" as const };
  return {
    persist: true as const,
    deviceId: input.deviceId,
    secret: input.secret,
    epoch: input.epoch as number,
  };
}
