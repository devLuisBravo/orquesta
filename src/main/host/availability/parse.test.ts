import { describe, expect, it } from 'vitest'
import {
  bitlockerState,
  bootHistory,
  causeOfProgram,
  dayKey,
  emptyPowerSettings,
  onBatterySince,
  parseActiveScheme,
  parseAvailabilityProbe,
  parseHostStarts,
  parsePowercfgSetting,
  programName,
  standbyDays,
  standbyReason
} from './parse'
import type { ProbeEvent } from './parse'

const MIN = 60_000
const HOUR = 60 * MIN
/** Hora local fija (los días y la medianoche son los de esta máquina). */
const at = (day: number, h: number, m = 0, s = 0): number => new Date(2026, 11, day, h, m, s).getTime()
const ev = (kind: ProbeEvent['kind'], time: number, data: ProbeEvent['data'] = null): ProbeEvent => ({ kind, at: time, data })

describe('salida del PowerShell', () => {
  it('lee una lectura completa', () => {
    const text =
      '\uFEFF{"bitlocker":1,"pwr":[0,0.27,2],"reboot":[0,0,0],"run":[1,-1],"hours":[9,0],"arso":[-1,-1],' +
      '"ev":[["b",2000,null],["r",1000,"MoUsoCoreWorker.exe"],["s",3000,12],["p",4000,0],["x",1,null],["l","mal",null]]}\r\n'
    expect(parseAvailabilityProbe(text)).toEqual({
      rebootPending: false,
      activeHours: { start: 9, end: 0 },
      arso: 'on',
      bitlocker: 'on',
      runKey: true,
      approved: true,
      source: 'battery',
      batteryPercent: 27,
      events: [ev('r', 1000, 'MoUsoCoreWorker.exe'), ev('b', 2000), ev('s', 3000, 12), ev('p', 4000, 0)]
    })
  })

  it('reinicio pendiente si cualquiera de las tres lo dice; sin saber si ninguna se pudo leer', () => {
    const reboot = (r: unknown): boolean | null => parseAvailabilityProbe(JSON.stringify({ reboot: r }))?.rebootPending ?? null
    expect(reboot([1, 0, 0])).toBe(true)
    expect(reboot([-1, 0, 1])).toBe(true)
    expect(reboot([-1, 0, 0])).toBe(false)
    expect(reboot([-1])).toBeNull()
    expect(reboot(null)).toBeNull()
  })

  it('ARSO, arranque con Windows, batería y una sola fila de eventos', () => {
    const p = (data: unknown) => parseAvailabilityProbe(JSON.stringify(data))
    expect(p({ arso: [1, -1] })?.arso).toBe('policy-off')
    expect(p({ arso: [0, 1] })?.arso).toBe('opted-out')
    expect(p({})?.arso).toBeNull()
    expect(p({ run: [1, 3] })).toMatchObject({ runKey: true, approved: false })
    expect(p({ run: [0, 2] })).toMatchObject({ runKey: false, approved: true })
    // Sin batería (estado 128): la carga no vale.
    expect(p({ pwr: [1, 1, 128] })).toMatchObject({ source: 'ac', batteryPercent: null })
    expect(p({ pwr: [255, 2, 255] })).toMatchObject({ source: null, batteryPercent: null })
    // PowerShell 5.1 desenvuelve la lista de una sola fila.
    expect(p({ ev: ['b', 5, null] })?.events).toEqual([ev('b', 5)])
  })

  it('lo que no es una lectura: null', () => {
    expect(parseAvailabilityProbe('')).toBeNull()
    expect(parseAvailabilityProbe('[1,2]')).toBeNull()
    expect(parseAvailabilityProbe('Get-WinEvent : error')).toBeNull()
  })

  it('del programa solo vale un nombre de archivo', () => {
    expect(programName('MoUsoCoreWorker.exe')).toBe('MoUsoCoreWorker.exe')
    expect(programName('C:\\WINDOWS\\system32\\x.exe')).toBeNull()
    expect(programName(42)).toBeNull()
  })

  it('BitLocker por el valor de la propiedad del Shell', () => {
    expect([1, 2, 3, 4, 5, 6, 8, 0, null].map((v) => bitlockerState(v))).toEqual([
      'on',
      'off',
      'changing',
      'changing',
      'suspended',
      'on',
      'off',
      null,
      null
    ])
  })
})

describe('arranques', () => {
  it('causa por el programa que pidió el reinicio', () => {
    expect(causeOfProgram('MoUsoCoreWorker.exe')).toBe('update')
    expect(causeOfProgram('TrustedInstaller.exe')).toBe('update')
    expect(causeOfProgram('StartMenuExperienceHost.exe')).toBe('user')
    expect(causeOfProgram('instalador.exe')).toBe('other')
    expect(causeOfProgram(null)).toBe('unknown')
  })

  // Lo que se vio en un portátil real (sin nombres): tres reinicios de Windows Update de madrugada.
  const events: ProbeEvent[] = [
    // Día 9: sesión abierta.
    ev('l', at(9, 9, 0)),
    // Día 10: Windows Update reinicia con la sesión abierta; arranca y TrustedInstaller pide otro reinicio. Nadie
    // vuelve a entrar: ARSO no funcionó.
    ev('r', at(10, 4, 34, 21), 'MoUsoCoreWorker.exe'),
    ev('o', at(10, 4, 34, 29)),
    ev('b', at(10, 4, 35, 44)),
    ev('r', at(10, 4, 37, 46), 'TrustedInstaller.exe'),
    ev('b', at(10, 4, 37, 59)),
    // Día 11: reinicia sin sesión abierta; se entra a mano por la tarde.
    ev('r', at(11, 3, 44, 17), 'MoUsoCoreWorker.exe'),
    ev('b', at(11, 3, 44, 36)),
    ev('l', at(11, 18, 0, 20)),
    // Día 13: con la sesión abierta; vuelve sola dos minutos después.
    ev('r', at(13, 4, 5, 35), 'MoUsoCoreWorker.exe'),
    ev('o', at(13, 4, 5, 41)),
    ev('b', at(13, 4, 6, 30)),
    ev('l', at(13, 4, 8, 21)),
    // Día 14: un corte de luz (Kernel-Power 41 al arrancar).
    ev('b', at(14, 12, 0)),
    ev('u', at(14, 12, 0, 4))
  ]

  it('del más reciente al más antiguo, con causa, sesión de antes y cuándo volvió', () => {
    const starts = [{ boot: at(13, 4, 6, 31), host: at(13, 4, 9, 0) }]
    const boots = bootHistory(events, starts, 10)
    expect(boots.map((b) => [b.cause, b.by, b.sessionOpen])).toEqual([
      ['unexpected', null, true],
      ['update', 'MoUsoCoreWorker.exe', true],
      ['update', 'MoUsoCoreWorker.exe', false],
      ['update', 'TrustedInstaller.exe', false],
      ['update', 'MoUsoCoreWorker.exe', null]
    ])
    // Día 11: sin sesión abierta (la del día 10 se cerró al reiniciar y nadie volvió a entrar): ARSO no tenía nada que
    // abrir.
    expect(boots[2]?.sessionOpen).toBe(false)
    expect(boots[1]).toMatchObject({ at: at(13, 4, 6, 30), sessionAt: at(13, 4, 8, 21), hostAt: at(13, 4, 9, 0) })
    expect(boots[2]).toMatchObject({ sessionAt: at(11, 18, 0, 20), hostAt: null })
    expect(bootHistory(events, [], 2)).toHaveLength(2)
  })

  it('un cierre de sesión mucho antes del reinicio: no había sesión', () => {
    const boots = bootHistory(
      [ev('b', at(1, 8)), ev('l', at(1, 9)), ev('o', at(1, 20)), ev('r', at(2, 4), 'MoUsoCoreWorker.exe'), ev('b', at(2, 4, 1))],
      [],
      5
    )
    expect(boots[0]?.sessionOpen).toBe(false)
  })
})

describe('esperas', () => {
  it('motivos', () => {
    expect([12, 21, 15, 1, 14, 55, 53, 28, 0x01000004, null].map((c) => standbyReason(c))).toEqual([
      'idle',
      'idle',
      'lid',
      'button',
      'button',
      'battery',
      'battery',
      'other',
      'other',
      'other'
    ])
  })

  it('une los despertares breves, reparte el tiempo entre días y cierra la de ahora', () => {
    const now = at(13, 10)
    const events = [
      // Día 11: una espera de 22:00 a 01:00 con un despertar de 1 min a las 23:00.
      ev('s', at(11, 22), 12),
      ev('w', at(11, 23)),
      ev('s', at(11, 23, 1), 0x01000004),
      ev('w', at(12, 1)),
      // Día 12: tapa, 30 min.
      ev('s', at(12, 9), 15),
      ev('w', at(12, 9, 30)),
      // Hoy: en espera desde las 9:30 (sin salida aún).
      ev('s', at(13, 9, 30), 12)
    ]
    const days = standbyDays(events, now, 7)
    expect(days).toHaveLength(7)
    expect(days.map((d) => d.day)).toEqual([13, 12, 11, 10, 9, 8, 7].map((d) => dayKey(at(d, 0))))
    expect(days[0]).toEqual({ day: dayKey(now), count: 1, ms: 30 * MIN, reasons: { idle: 1 } })
    expect(days[1]).toEqual({ day: dayKey(at(12, 0)), count: 1, ms: HOUR + 30 * MIN, reasons: { lid: 1 } })
    expect(days[2]).toEqual({ day: dayKey(at(11, 0)), count: 1, ms: 2 * HOUR - MIN, reasons: { idle: 1 } })
    expect(days[3]).toMatchObject({ count: 0, ms: 0, reasons: {} })
  })

  it('un arranque en mitad de una espera la cierra', () => {
    const days = standbyDays([ev('s', at(13, 1), 12), ev('b', at(13, 2))], at(13, 10), 1)
    expect(days[0]).toMatchObject({ count: 1, ms: HOUR })
  })
})

describe('batería', () => {
  it('desde el último cambio a batería de este arranque; si no, desde que arrancó', () => {
    const boot = at(13, 4)
    expect(onBatterySince([ev('p', at(13, 17), 0)], 'battery', boot)).toBe(at(13, 17))
    expect(onBatterySince([ev('p', at(12, 17), 0)], 'battery', boot)).toBe(boot)
    expect(onBatterySince([ev('p', at(13, 17), 1)], 'battery', boot)).toBe(boot)
    expect(onBatterySince([ev('p', at(13, 17), 0)], 'ac', boot)).toBeNull()
  })
})

describe('powercfg', () => {
  const spanish = [
    'GUID de plan de energía: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado)',
    '  Alias de GUID: SCHEME_BALANCED',
    '  GUID de subgrupo: 238c9fa8-0aad-41ed-83f4-97be242c8f20  (Suspender)',
    '    GUID de configuraci¢n de energ¡a: 29f6c1db-86da-48c5-9fdb-f2b67b1f44da  (Suspender tras)',
    '      Alias de GUID: STANDBYIDLE',
    '      M¡nima configuraci¢n posible: 0x00000000',
    '      M xima configuraci¢n posible: 0xffffffff',
    '      Incremento de configuraci¢n posible: 0x00000001',
    '    ¡ndice de configuraci¢n de corriente alterna actual: 0x00000708',
    '    ¡ndice de configuraci¢n de corriente continua actual: 0x00001c20',
    ''
  ].join('\r\n')
  const englishList = [
    'Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced)',
    '    Power Setting GUID: 5ca83367-6e45-459f-a27b-476b1d01c936  (Lid close action)',
    '      Possible Setting Index: 000',
    '      Possible Setting Friendly Name: Do nothing',
    '      Possible Setting Index: 001',
    '    Current AC Power Setting Index: 0x00000001',
    '    Current DC Power Setting Index: 0x00000001'
  ].join('\n')

  it('corriente y batería son los dos últimos índices, en cualquier idioma', () => {
    expect(parsePowercfgSetting(spanish)).toEqual({ ac: 1800, dc: 7200 })
    expect(parsePowercfgSetting(englishList)).toEqual({ ac: 1, dc: 1 })
    expect(parsePowercfgSetting('Parámetros no válidos.')).toEqual({ ac: null, dc: null })
  })

  it('el plan activo', () => {
    expect(parseActiveScheme(spanish)).toBe('381b4222-f694-41f0-9685-ff5bb260df2e')
    expect(parseActiveScheme('nada')).toBeNull()
  })

  it('sin leer', () => {
    expect(emptyPowerSettings().lid).toEqual({ ac: null, dc: null })
  })
})

describe('registro de arranques del anfitrión', () => {
  it('lee las líneas buenas y salta las rotas', () => {
    expect(parseHostStarts('{"boot":1,"host":2}\n{"boot":3\nbasura\n{"boot":"x","host":4}\n\n{"boot":5,"host":6}\n')).toEqual([
      { boot: 1, host: 2 },
      { boot: 5, host: 6 }
    ])
  })
})
