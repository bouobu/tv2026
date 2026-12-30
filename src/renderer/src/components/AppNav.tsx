import { useState, type ReactElement, type ReactNode } from 'react'
import { useTvMode } from '../lib/tvMode'
import { PowerMenu } from '../features/power/PowerMenu'
import { FocusZone, useFocusItem } from '../lib/remote/focus'
import { SourceSwitcher } from './SourceSwitcher'
import logo from '../../../../docs/brand/zapp-logo.svg'
import {
  cn,
  Spinner,
  IconFilm,
  IconSearch,
  IconTv,
  IconBroadcast,
  IconLibrary,
  IconQueue,
  IconRecord,
  IconRefresh,
  IconSettings,
  IconPower,
  IconHome,
  IconMessage
} from './ui'

export type Route =
  | 'home'
  | 'search'
  | 'catalog'
  | 'series'
  | 'live'
  | 'library'
  | 'scheduled'
  | 'downloads'
  | 'settings'

export function AppNav({
  route,
  onNavigate,
  activeDownloads,
  scheduledCount,
  busyReason,
  settingsHasUnseen,
  onUpdateAll,
  updatingAll,
  onOpenFeedback
}: {
  route: Route
  onNavigate: (route: Route) => void
  activeDownloads: number
  /** Active reminders/recordings (for the "Programmés" badge). */
  scheduledCount?: number
  busyReason: 'download' | 'playback' | null
  /** Show a "what's new" dot on the Réglages item after an update. */
  settingsHasUnseen?: boolean
  /** Refresh movies + series + live catalogs (with confirmation, handled by App). */
  onUpdateAll?: () => void
  /** True while the global refresh is running (shows a spinner). */
  updatingAll?: boolean
  /** Open voluntary feedback / bug report modal. */
  onOpenFeedback?: () => void
}): ReactElement {
  // TV mode: no window frame, so the menu offers to quit / sleep / shut down.
  const tvMode = useTvMode()
  const [powerOpen, setPowerOpen] = useState(false)
  const wide = !tvMode
  const item = (
    r: Route,
    key: string,
    label: string,
    icon: ReactNode,
    badge?: number
  ): ReactElement => (
    <NavButton
      focusKey={key}
      label={label}
      active={route === r}
      onClick={() => onNavigate(r)}
      icon={icon}
      badge={badge}
      wide={wide}
    />
  )
  return (
    <FocusZone focusKey="nav" className="flex min-h-0 shrink-0">
      {/* Scrolls on short windows (1080p at 150 %, player bar open, TV mode) so
          « Tout mettre à jour » and « Réglages » are never cut off. */}
      <nav
        className={cn(
          'flex min-h-0 shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain border-r border-gray-800 bg-surface-sunken py-5',
          wide ? 'w-60 px-3' : 'w-16 items-center'
        )}
      >
        <HomeButton onClick={() => onNavigate('home')} wide={wide} />
        <SourceSwitcher wide={wide} onManage={() => onNavigate('settings')} />
        {item('home', 'nav-home-screen', 'Accueil', <IconHome size={20} />)}
        {item(
          'search',
          'nav-search',
          'Recherche (films, séries, chaînes) — Ctrl+K',
          <IconSearch size={20} />
        )}
        {item('catalog', 'nav-catalog', 'Films', <IconFilm size={20} />)}
        {item('series', 'nav-series', 'Séries', <IconTv size={20} />)}
        {item('live', 'nav-live', 'Direct & guide TV', <IconBroadcast size={20} />)}
        {item(
          'scheduled',
          'nav-scheduled',
          'Programmés (rappels & enregistrements)',
          <IconRecord size={20} />,
          scheduledCount && scheduledCount > 0 ? scheduledCount : undefined
        )}
        {item(
          'library',
          'nav-library',
          'Bibliothèque (fichiers téléchargés)',
          <IconLibrary size={20} />
        )}
        {item(
          'downloads',
          'nav-downloads',
          'Téléchargements',
          <IconQueue size={20} />,
          activeDownloads > 0 ? activeDownloads : undefined
        )}
        <div className="mt-auto" />
        {wide && <ConnectionCard busyReason={busyReason} activeDownloads={activeDownloads} />}
        {onUpdateAll && (
          <NavButton
            focusKey="nav-update-all"
            label="Tout mettre à jour (films, séries, direct)"
            active={false}
            disabled={updatingAll}
            onClick={onUpdateAll}
            icon={updatingAll ? <Spinner size={18} /> : <IconRefresh size={18} />}
            wide={wide}
          />
        )}
        {!wide && busyReason && (
          <span
            className={cn(
              'mb-1 h-2 w-2 rounded-full',
              busyReason === 'playback' ? 'bg-amber-300' : 'bg-emerald-400'
            )}
            title={
              busyReason === 'playback'
                ? 'Connexion : lecture en cours'
                : 'Connexion : téléchargement'
            }
          />
        )}
        {tvMode && (
          <NavButton
            focusKey="nav-power"
            label="Éteindre"
            active={false}
            onClick={() => setPowerOpen(true)}
            icon={<IconPower size={20} />}
            wide={wide}
          />
        )}
        {powerOpen && <PowerMenu onClose={() => setPowerOpen(false)} />}
        {onOpenFeedback && (
          <NavButton
            focusKey="nav-feedback"
            label="Envoyer un retour (bug, décalage, idée)"
            active={false}
            onClick={onOpenFeedback}
            icon={<IconMessage size={19} />}
            wide={wide}
          />
        )}
        <NavButton
          focusKey="nav-settings"
          label={settingsHasUnseen ? 'Réglages — nouveautés disponibles' : 'Réglages'}
          active={route === 'settings'}
          onClick={() => onNavigate('settings')}
          icon={<IconSettings size={20} />}
          dot={settingsHasUnseen}
          wide={wide}
        />
      </nav>
    </FocusZone>
  )
}

/** « Connexion libre / occupée » — the single provider connection, always visible. */
function ConnectionCard({
  busyReason,
  activeDownloads
}: {
  busyReason: 'download' | 'playback' | null
  activeDownloads: number
}): ReactElement {
  const state =
    busyReason === 'playback'
      ? {
          dot: 'bg-amber-300',
          title: 'Lecture en cours',
          text: 'Les téléchargements sont en pause et reprendront ensuite.'
        }
      : busyReason === 'download'
        ? {
            dot: 'bg-emerald-400',
            title: 'Téléchargement en cours',
            text: 'Lancer une lecture le mettra en pause.'
          }
        : {
            dot: 'bg-emerald-400',
            title: 'Connexion libre',
            text: '1 connexion autorisée par ton abonnement.'
          }
  return (
    <div className="mb-2 flex flex-col gap-1.5 rounded-xl border border-gray-800 bg-surface-raised p-3">
      <span className="flex items-center gap-2 text-[13px] font-semibold text-gray-100">
        <span className={cn('h-2 w-2 rounded-full', state.dot)} />
        {state.title}
      </span>
      <span className="text-xs leading-relaxed text-gray-400">{state.text}</span>
      {activeDownloads > 0 && (
        <span className="text-xs text-gray-300">
          {activeDownloads} téléchargement{activeDownloads > 1 ? 's' : ''} en file
        </span>
      )}
    </div>
  )
}

function HomeButton({ onClick, wide }: { onClick: () => void; wide: boolean }): ReactElement {
  const { ref, itemProps } = useFocusItem<HTMLButtonElement>({ focusKey: 'nav-home' })
  return (
    <button
      ref={ref}
      {...itemProps}
      type="button"
      onClick={onClick}
      title="Accueil"
      aria-label="Accueil"
      className={cn('mb-4 flex items-center gap-2.5 rounded-xl', wide ? 'px-2' : '')}
    >
      <img src={logo} alt="" width={36} height={36} className="flex-none" />
      {wide && <span className="font-display text-xl font-extrabold tracking-tight">Zapp</span>}
    </button>
  )
}

function NavButton({
  focusKey,
  label,
  active,
  onClick,
  icon,
  badge,
  dot,
  disabled,
  wide
}: {
  /** Remote-control key: `nav-<route>`. */
  focusKey: string
  label: string
  active: boolean
  onClick: () => void
  icon: ReactNode
  badge?: number
  /** Small notification dot (no count), e.g. "what's new". */
  dot?: boolean
  disabled?: boolean
  /** Desktop: full-width row with its label; TV: the icon rail. */
  wide: boolean
}): ReactElement {
  const { ref, itemProps } = useFocusItem<HTMLButtonElement>({ focusKey, focusable: !disabled })
  return (
    <button
      ref={ref}
      {...itemProps}
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={cn(
        'nav-button relative flex h-11 shrink-0 items-center rounded-xl transition-colors disabled:opacity-50',
        wide ? 'w-full justify-start gap-3 px-3 text-left' : 'w-11 justify-center',
        active
          ? 'bg-[#2a1f35] text-white'
          : 'text-gray-400 hover:bg-white/[0.06] hover:text-gray-100'
      )}
    >
      {icon}
      {/* TV mode: visible while the menu has the selection (tooltips need a mouse). */}
      <span className="nav-label flex-1 whitespace-nowrap text-sm font-medium">
        {label.split(/ [—(]/)[0]}
      </span>
      {badge != null && wide && (
        <span className="text-xs font-semibold text-accent-hover">{badge}</span>
      )}
      {badge != null && !wide && (
        <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg">
          {badge}
        </span>
      )}
      {badge == null && dot && (
        <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full border border-surface-sunken bg-accent" />
      )}
    </button>
  )
}
