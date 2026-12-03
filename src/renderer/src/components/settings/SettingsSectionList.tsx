// Lista de secciones de ajustes en la pestaña ⚙ Ajustes del panel derecho (Fase 4). La implementa ui-settings.

export interface SettingsSectionListProps {
  projectPath: string
}

export function SettingsSectionList({ projectPath }: SettingsSectionListProps): React.JSX.Element {
  return <p className="p-3 text-dim">Ajustes de {projectPath}</p>
}
