type NativeInput = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'className'>

/** Campo de texto del sistema: caja opaca, 13 px, anillo de acento al enfocarlo. `mono` para código, rutas y claves. */
export function Input({
  mono = false,
  className = '',
  ...props
}: NativeInput & { mono?: boolean; className?: string }): React.JSX.Element {
  const cls = `ui-input${mono ? ' ui-input--mono' : ''}${className ? ` ${className}` : ''}`
  return <input className={cls} {...props} />
}

/**
 * Un control con su etiqueta encima (12 px, gris) y, si lo lleva, de dónde sale su valor (`hint`, «del space self»).
 * Es un `<label>`: el clic en la etiqueta enfoca el control. Con `as="div"`, para los que ya llevan su nombre (un
 * `Select`, un grupo de botones).
 */
export function Field({
  label,
  hint,
  as: Tag = 'label',
  className = '',
  children
}: {
  label: React.ReactNode
  hint?: React.ReactNode
  as?: 'label' | 'div'
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tag className={className ? `ui-field ${className}` : 'ui-field'}>
      <span className="ui-field-l">
        {label}
        {hint && <span className="ui-field-hint">· {hint}</span>}
      </span>
      {children}
    </Tag>
  )
}
