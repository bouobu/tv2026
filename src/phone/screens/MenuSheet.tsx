/** Les réglages dont on se sert peu, hors de l'accueil. */
import type { ReactElement } from 'react'
import { IconFullscreen, IconMessage, IconPower, IconRefresh } from '@renderer/components/ui/icons'
import { useNav, type SheetName } from '../lib/nav'
import { canFillScreen, toggleFullScreen, useFullScreen } from '../lib/pageFullscreen'
import { lastUpdate } from '../lib/refresh'
import { sourceSummary } from '../lib/sources'
import { usePhone } from '../lib/store'
import { IconChevronRight, IconSources } from '../ui/icons'
import { Sheet, SheetRow } from '../ui/Sheet'

export function MenuSheet(): ReactElement {
  const { back, openSheet } = useNav()
  const fullScreen = useFullScreen()
  const connections = usePhone((s) => s.server?.connections ?? [])
  const scope = usePhone((s) => s.sourceScope)
  const running = usePhone((s) => Boolean(s.refresh?.running))
  const updatedAt = usePhone((s) => s.refresh?.finishedAt ?? null)
  const canPowerOff = usePhone((s) => s.server?.canPowerOff === true)
  const updated = lastUpdate(updatedAt)

  const row = (
    name: SheetName,
    title: string,
    icon: ReactElement,
    detail?: string,
    /** Une ligne qui mène plus loin le montre. */
    chevron = true
  ): ReactElement => (
    <SheetRow
      icon={icon}
      title={title}
      detail={detail}
      trailing={chevron && <IconChevronRight className="flex-none text-gray-400" />}
      onSelect={() => openSheet(name)}
    />
  )

  return (
    <Sheet name="menu" title="Menu">
      {connections.length > 1 &&
        row('sources', 'Sources', <IconSources />, sourceSummary(connections, scope))}
      {row(
        'refresh',
        'Mettre à jour le catalogue',
        <IconRefresh size={22} />,
        running ? 'Mise à jour en cours…' : updated ? `Dernière mise à jour ${updated}` : undefined,
        false
      )}
      {canFillScreen() && (
        <SheetRow
          icon={<IconFullscreen size={22} />}
          title={fullScreen ? 'Quitter le plein écran' : 'Plein écran'}
          detail={fullScreen ? undefined : 'Masque la barre d’adresse'}
          onSelect={() => {
            void toggleFullScreen()
            back()
          }}
        />
      )}
      {row('feedback', 'Signaler un problème', <IconMessage size={22} />)}
      {row(
        'power',
        canPowerOff ? 'Éteindre ou mettre en veille le PC' : 'Quitter Zapp sur le PC',
        <IconPower size={22} />,
        'Une confirmation est demandée'
      )}
    </Sheet>
  )
}
