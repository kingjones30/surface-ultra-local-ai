import {
  ArrowRight, AudioWaveform, BookOpen, Check, ChevronRight, Cpu, Download, ExternalLink, Eye, FileText,
  FolderOpen, Gauge, Hammer, HardDrive, Home, LayoutGrid, Loader2, MemoryStick, MessagesSquare, Mic,
  Minus, MonitorCheck, MoreHorizontal, Package, Pause, Play, Plug, RotateCcw, ScrollText,
  Search, Send, Settings, ShieldCheck, Sparkles, Square, Trash2, Volume2, WandSparkles, X, Zap, type LucideIcon,
} from 'lucide-react';

const ICONS = {
  welcome: Sparkles, home: Home, check: MonitorCheck, essentials: Package, engine: Zap,
  models: LayoutGrid, copilot: Plug, wand: WandSparkles, settings: Settings, guide: BookOpen, logs: ScrollText,
  voice: AudioWaveform, mic: Mic, speak: Volume2, search: Search,
  x: X, minus: Minus, maximise: Square, arrow: ArrowRight, chevron: ChevronRight, checkmark: Check,
  shield: ShieldCheck, gauge: Gauge, chat: MessagesSquare, eye: Eye, disk: HardDrive,
  memory: MemoryStick, cpu: Cpu, download: Download, folder: FolderOpen, build: Hammer,
  trash: Trash2, pause: Pause, resume: Play, external: ExternalLink, more: MoreHorizontal,
  send: Send, file: FileText, retry: RotateCcw,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 18, strokeWidth = 2, className, spin }: {
  name: IconName; size?: number; strokeWidth?: number; className?: string; spin?: boolean;
}) {
  const Cmp = ICONS[name] ?? Sparkles;
  return <Cmp size={size} strokeWidth={strokeWidth} className={`${spin ? 'spin ' : ''}${className ?? ''}`} aria-hidden="true" />;
}
export function Spinner({ size = 16 }: { size?: number }) {
  return <Loader2 size={size} className="spin" aria-hidden="true" />;
}
