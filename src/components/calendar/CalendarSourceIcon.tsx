import { Banknote, CalendarDays, ChartNoAxesCombined, ClipboardList, CreditCard, Gift, Landmark, Wallet } from 'lucide-react'
import type { CalendarSource } from '../../types/api'
import { SOURCE_COLORS, SOURCE_LABELS } from './calendarView'

const icons = {
  rsu: Gift, espp: ChartNoAxesCombined, payroll: Banknote, dividend: Wallet,
  card: CreditCard, tax: Landmark, ritual: ClipboardList, custom: CalendarDays,
}

export default function CalendarSourceIcon({ source }: { source: CalendarSource }) {
  const Icon = icons[source]
  return <Icon className="cal-source-icon" size={16} color={SOURCE_COLORS[source]} role="img" aria-label={SOURCE_LABELS[source]} />
}
