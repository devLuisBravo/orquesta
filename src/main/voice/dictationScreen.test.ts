import { describe, expect, it } from 'vitest'
import {
  appendTail,
  dictationError,
  hasBanner,
  isDictationStopped,
  isTrustDialog,
  isTrustRefused,
  isVoiceUnavailable,
  screenText,
  SCREEN_TAIL_CHARS,
  trustSelection
} from './dictationScreen'

// Trozos reales de `claude` 2.1.346 en Windows (diálogo de confianza de una carpeta nueva).
const TRUST_DIALOG =
  'Quick\x1b[1Csafety\x1b[1Ccheck:\x1b[1CIs\x1b[1Cthis\x1b[1Ca\x1b[1Cproject\x1b[1Cyou\x1b[1Ccreated\x1b[1Cor\x1b[1Cone\x1b[1Cyou\x1b[1Ctrust?' +
  '\x1b[11;2HClaude\x1b[1CCode\'ll\x1b[1Cbe\x1b[1Cable\x1b[1Cto\x1b[1Cread,\x1b[1Cedit,\x1b[1Cand\x1b[1Cexecute\x1b[1Cfiles\x1b[1Chere.' +
  '\x1b[38;2;153;153;153m\x1b]8;id=u-1;https://code.claude.com/docs/en/security\x1b\\\x1b[13;2HSecurity guide\x1b[38;2;177;185;249m\x1b]8;;\x1b\\' +
  '\x1b[15;2H❯\x1b[1CNo,\x1b[1Cexit\x1b[m\x1b[16;4HYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder' +
  '\x1b[38;2;153;153;153m\x1b[18;2Henter\x1b[1Cto\x1b[1Cconfirm\x1b[1C·\x1b[1Cesc\x1b[1Cto\x1b[1Ccancel\x1b[m'
const AFTER_DOWN = '\x1b[15;2H  No, exit\x1b[16;2H❯ Yes, I trust this folder\x1b[>4m'
const REFUSED = "\x1b[20;1HClaude Code didn't start because this folder isn't trusted.\r\nRun claude again and choose Yes, or run it in another folder.\r\n"

describe('screenText', () => {
  it('los saltos de cursor como espacios o líneas, sin colores ni enlaces', () => {
    const text = screenText(TRUST_DIALOG)
    expect(text).toContain('Is this a project you created or one you trust?')
    expect(text).toContain('\n❯ No, exit\nYes, I trust this folder')
    expect(text).not.toContain('\x1b')
  })
})

describe('diálogo de confianza', () => {
  it('se reconoce y viene marcado «No, exit»; tras la flecha, «Yes»', () => {
    const first = appendTail('', TRUST_DIALOG)
    expect(isTrustDialog(first)).toBe(true)
    expect(trustSelection(first)).toBe('no')
    expect(trustSelection(appendTail(first, AFTER_DOWN))).toBe('yes')
  })

  it('también con números delante de las opciones', () => {
    expect(trustSelection('❯ 1. Yes, I trust this folder\n  2. No, exit')).toBe('yes')
    expect(trustSelection('  1. Yes, I trust this folder\n❯ 2. No, exit')).toBe('no')
    expect(trustSelection('nada')).toBeNull()
  })

  it('reconoce la salida si no se confió', () => {
    expect(isTrustRefused(screenText(REFUSED))).toBe(true)
  })
})

describe('cabecera y textos del dictado', () => {
  it('cabecera de la sesión', () => {
    expect(hasBanner(' ▐▛███▜▌   Claude Code v2.1.346\r\n')).toBe(true)
    expect(hasBanner('Claude Code')).toBe(false)
  })

  it('fallos del dictado', () => {
    expect(dictationError("Couldn't start recording. Check that your microphone is accessible.")).toBe('microphone')
    expect(dictationError('Microphone access is denied')).toBe('microphone')
    expect(dictationError('No audio detected from microphone')).toBe('no-audio')
    expect(dictationError('No speech detected')).toBe('no-speech')
    expect(dictationError('Voice connection failed')).toBe('connection')
    expect(dictationError('Voice input is failing repeatedly and has been paused')).toBe('paused')
    expect(dictationError('● REC · tap to send')).toBeNull()
  })

  it('dictado no disponible con esta sesión', () => {
    expect(isVoiceUnavailable('/voice needs a Claude subscription')).toBe(true)
    expect(isVoiceUnavailable("/voice isn't available with Amazon Bedrock")).toBe(true)
    expect(isVoiceUnavailable('Voice mode needs a Claude.ai account')).toBe(true)
    expect(isVoiceUnavailable('Voice mode is disabled by your organization\'s policy')).toBe(true)
    expect(isVoiceUnavailable('listening…')).toBe(false)
  })

  it('grabación parada sola', () => {
    expect(isDictationStopped('text kept · dictation stopped after 1m with no new words')).toBe(true)
    expect(isDictationStopped('● REC · tap to send')).toBe(false)
  })

  it('el final recordado tiene tope', () => {
    const tail = appendTail('x'.repeat(SCREEN_TAIL_CHARS), 'fin')
    expect(tail).toHaveLength(SCREEN_TAIL_CHARS)
    expect(tail.endsWith('fin')).toBe(true)
  })
})
