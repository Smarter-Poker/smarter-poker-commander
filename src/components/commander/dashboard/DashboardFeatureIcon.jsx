import { ClipboardList, UserCog, Tablet, Upload, BadgeCheck, Monitor, Trophy, LayoutTemplate, Tv, Medal, Timer, Ticket, CalendarDays, Gavel, LayoutGrid, Shuffle, Map, PlusCircle, BellRing, RotateCw, Landmark, Users, Clock, Building2, CalendarClock, Repeat, Hourglass, ShieldAlert, SlidersHorizontal, Gift, Megaphone, Sparkles, ListOrdered, Wrench, LayoutDashboard, Video, Bell, Tag, UserSquare, Spade, FileBarChart, Award, FileText, DollarSign, UserCheck, Activity, BarChart3, LineChart, PieChart, Gauge, Receipt, Rss, TrendingDown, Settings, Info, Moon, Download, HardDriveDownload, HeartHandshake, Store, Star } from 'lucide-react';

const featureIcons = { ClipboardList, UserCog, Tablet, Upload, BadgeCheck, Monitor, Trophy, LayoutTemplate, Tv, Medal, Timer, Ticket, CalendarDays, Gavel, LayoutGrid, Shuffle, Map, PlusCircle, BellRing, RotateCw, Landmark, Users, Clock, Building2, CalendarClock, Repeat, Hourglass, ShieldAlert, SlidersHorizontal, Gift, Megaphone, Sparkles, ListOrdered, Wrench, LayoutDashboard, Video, Bell, Tag, UserSquare, Spade, FileBarChart, Award, FileText, DollarSign, UserCheck, Activity, BarChart3, LineChart, PieChart, Gauge, Receipt, Rss, TrendingDown, Settings, Info, Moon, Download, HardDriveDownload, HeartHandshake, Store, Star };

export default function DashboardFeatureIcon({ name }) {
  const Icon = featureIcons[name];
  return Icon ? <Icon size={18} aria-hidden="true" /> : null;
}
