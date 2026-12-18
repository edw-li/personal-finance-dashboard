import { ArrowUp } from 'lucide-react'

export default function SectionHeading({ id, title }: { id: string; title: string }) {
  return (
    <div className="connections-heading">
      <h2 className="eyebrow" id={id}>{title}</h2>
      <a href="#connections-top">Back to top <ArrowUp size={14} aria-hidden="true" /></a>
    </div>
  )
}
