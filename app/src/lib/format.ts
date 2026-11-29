export const fmtGB = (b: number) => `${(b / 1e9).toFixed(1)}\u00A0GB`;
export const fmtSpeed = (bps: number) => (bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} MB/s` : `${Math.round(bps / 1e3)} KB/s`);
export const fmtEta = (s: number | null) => (s === null ? '—' : s < 60 ? `${s}s left` : s < 3600 ? `${Math.ceil(s / 60)} min left` : `${(s / 3600).toFixed(1)} h left`);
