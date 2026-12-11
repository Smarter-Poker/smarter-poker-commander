import { Activity, Award, BadgeCheck, BarChart3, Bell, BellRing, Building2, CalendarClock, CalendarDays, Clock, DollarSign, Download, Gauge, Gavel, HardDriveDownload, HeartHandshake, Hourglass, Info, LayoutDashboard, LayoutGrid, LayoutTemplate, LineChart, ListOrdered, Medal, Megaphone, Monitor, Moon, PieChart, PlusCircle, Receipt, Repeat, RotateCw, Rss, Settings, ShieldAlert, SlidersHorizontal, Spade, Sparkles, Star, Store, Tablet, Tag, Ticket, Timer, TrendingDown, Upload, UserCheck, UserSquare, Video, Wrench } from 'lucide-react';

const ICONS = { Activity, Award, BadgeCheck, BarChart3, Bell, BellRing, Building2, CalendarClock, CalendarDays, Clock, DollarSign, Download, Gauge, Gavel, HardDriveDownload, HeartHandshake, Hourglass, Info, LayoutDashboard, LayoutGrid, LayoutTemplate, LineChart, ListOrdered, Medal, Megaphone, Monitor, Moon, PieChart, PlusCircle, Receipt, Repeat, RotateCw, Rss, Settings, ShieldAlert, SlidersHorizontal, Spade, Sparkles, Star, Store, Tablet, Tag, Ticket, Timer, TrendingDown, Upload, UserCheck, UserSquare, Video, Wrench };

export default function DashboardFeatureIcon({ name }) {
  const Icon = ICONS[name];
  return Icon ? <Icon size={18} aria-hidden="true" /> : null;
}
