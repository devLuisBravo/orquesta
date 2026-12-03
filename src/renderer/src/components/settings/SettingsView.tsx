// Editor de ajustes del proyecto en el centro (Fase 4). Lo implementa ui-settings.

export interface SettingsViewProps {
  projectPath: string
  /** Vuelve a las terminales. */
  onClose(): void
}

export function SettingsView({ projectPath, onClose }: SettingsViewProps): React.JSX.Element {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 text-dim">
      <span>Ajustes de {projectPath}</span>
      <button type="button" onClick={onClose} className="text-accent">
        Volver a las terminales
      </button>
    </div>
  )
}
