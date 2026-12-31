import {
  Activity, ArrowLeft, ArrowRight, ArrowUpRight, AudioWaveform, BookOpen, Bot, Boxes, Check, ChevronDown, ChevronRight,
  ChevronsLeft, ChevronsRight, Circle, CircleCheck, Clock, Compass, Copy, Cpu, Download, ExternalLink, Eye, Feather, FileSearch,
  FileText, FlaskConical, FolderOpen, Gauge, Hammer, HardDrive, Home, Info, LayoutGrid, Library, ListChecks, Loader2, Lock,
  MemoryStick, MessagesSquare, Mic, Minus, MonitorCheck, MoreHorizontal, Package, PanelLeftClose, PanelLeftOpen, Pause,
  Play, Plug, Puzzle, Rocket, Route, RotateCcw, ScrollText, Search, Send, Settings, ShieldCheck, SlidersHorizontal, Sparkles,
  Square, Stethoscope, Terminal, Trash2, Volume2, WandSparkles, Wrench, X, Zap,
  type LucideIcon,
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
  panelClose: PanelLeftClose, panelOpen: PanelLeftOpen, chevronDown: ChevronDown, circle: Circle, circleCheck: CircleCheck,
  copy: Copy, terminal: Terminal, bot: Bot, compass: Compass, library: Library, activity: Activity, back: ArrowLeft,
  info: Info, sliders: SlidersHorizontal, clock: Clock, lock: Lock, arrowUpRight: ArrowUpRight, list: ListChecks,
  boxes: Boxes, fileSearch: FileSearch, flask: FlaskConical, puzzle: Puzzle, stethoscope: Stethoscope,
  rocket: Rocket, wrench: Wrench, foldLeft: ChevronsLeft, foldRight: ChevronsRight, hermes: Feather, route: Route,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 18, strokeWidth = 1.75, className, spin }: {
  name: IconName; size?: number; strokeWidth?: number; className?: string; spin?: boolean;
}) {
  const Cmp = ICONS[name] ?? Sparkles;
  return <Cmp size={size} strokeWidth={strokeWidth} className={`${spin ? 'spin ' : ''}${className ?? ''}`} aria-hidden="true" />;
}
export function Spinner({ size = 16 }: { size?: number }) {
  return <Loader2 size={size} className="spin" aria-hidden="true" />;
}
