/** The device zone (D10: Hevy stores none, so the device decides). */
export const deviceZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
