import { spawn } from 'node:child_process'

/**
 * In-process stand-in for the Host `ctx.shell` service used by unit tests.
 * It implements the request/spec split and the foreground result projection.
 */
export function createTestShell() {
  const calls = []
  return {
    calls,
    resolve(request) {
      calls.push({ type: 'resolve', request })
      return {
        command: request.command,
        workdir: request.workdir ?? process.cwd(),
        timeoutMs: request.timeoutMs ?? 10_000,
        onExpiry: request.onExpiry ?? 'kill',
        stdoutMaxBytes: request.stdoutMaxBytes ?? 256 * 1024,
        ...(request.stdin !== undefined ? { stdin: request.stdin } : {}),
        ...(request.env !== undefined ? { env: request.env } : {}),
        ...(request.dshEnv !== undefined ? { dshEnv: request.dshEnv } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
      }
    },
    execute(spec) {
      calls.push({ type: 'execute', spec })
      const result = new Promise((resolve) => {
        let stdout = ''
        let stderr = ''
        let timedOut = false
        let settled = false
        let child
        try {
          child = spawn('/bin/bash', ['-c', spec.command], {
            cwd: spec.workdir,
            env: { ...process.env, ...spec.env },
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        } catch (error) {
          resolve({
            exitCode: null,
            signal: null,
            timedOut: false,
            aborted: false,
            timeoutMs: spec.timeoutMs,
            stdout: { text: '', truncated: false },
            stderr: { text: String(error), truncated: false },
          })
          return
        }

        const finish = (exitCode, signal) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve({
            exitCode,
            signal,
            timedOut,
            aborted: false,
            timeoutMs: spec.timeoutMs,
            stdout: { text: stdout, truncated: false },
            stderr: { text: stderr, truncated: false },
          })
        }
        const timer = spec.onExpiry === 'kill'
          ? setTimeout(() => {
              timedOut = true
              child.kill('SIGKILL')
            }, spec.timeoutMs)
          : undefined

        child.stdout.on('data', (chunk) => {
          if (stdout.length < spec.stdoutMaxBytes) stdout += chunk.toString('utf8')
        })
        child.stderr.on('data', (chunk) => {
          stderr += chunk.toString('utf8')
        })
        child.on('error', (error) => {
          stderr += String(error)
          finish(null, null)
        })
        child.on('close', (code, signal) => finish(code, signal))
        child.stdin.on('error', () => {})
        child.stdin.end(spec.stdin ?? '')
      })
      return { result: () => result }
    },
  }
}
