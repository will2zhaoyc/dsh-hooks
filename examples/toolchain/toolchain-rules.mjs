const RUNTIME_TOOLS = new Set([
  'node',
  'nodejs',
  'python',
  'python3',
  'python-tk',
  'java',
  'openjdk',
  'go',
  'golang',
  'rust',
  'rustup',
  'ruby',
  'php',
  'dotnet',
  'bun',
  'deno',
  'pnpm',
  'yarn',
  'npm',
  'uv',
  'pipx',
  'gradle',
  'maven',
  'jenv',
  'sdkman',
])

const VERSION_MANAGERS = new Set(['nvm', 'fnm', 'volta', 'pyenv', 'rbenv', 'asdf', 'mise'])

const CONTAINER_TOOLS = new Set([
  'docker',
  'docker-compose',
  'docker-desktop',
  'colima',
  'podman',
  'lima',
  'limactl',
  'nerdctl',
  'rancher-desktop',
  'podman-desktop',
])

const JAVA_CASKS = new Set([
  'temurin',
  'zulu',
  'corretto',
  'semeru',
  'java',
  'openjdk',
  'microsoft-openjdk',
  'sapmachine',
])

const ALL_MISE = new Set([...RUNTIME_TOOLS, ...VERSION_MANAGERS])

const ALIASES = {
  nodejs: 'node',
  npm: 'node',
  python3: 'python',
  golang: 'go',
  rustup: 'rust',
  'python-tk': 'python',
  openjdk: 'java',
  jenv: 'java',
  sdkman: 'java',
}

const DEFAULT_VERSION = {
  node: 'lts',
  java: 'lts',
  python: '3.15',
  gradle: '9',
  maven: '3',
  bun: '1',
  pnpm: '12',
  uv: '0.13',
  pipx: '1',
}

const SUDO = [
  'toolchain-guard 拦截：不要使用 sudo。',
  '安装/升级用用户级命令（mise、brew）；需要管理员权限时让用户手动执行。',
].join('\n')

const NPM_GLOBAL = [
  'toolchain-guard 拦截：不要全局安装 npm 包。',
  '项目依赖用 `pnpm add` / `npm install`；确实需要全局 CLI 时用 `mise use -g npm:<pkg>`。',
].join('\n')

const PIP_SYSTEM = [
  'toolchain-guard 拦截：不要向系统 Python 安装包。',
  '用 `uv venv` + `uv pip install`，或项目虚拟环境；不要 `--break-system-packages`。',
].join('\n')

const CURL_PIPE = [
  'toolchain-guard 拦截：不要直接把远程脚本管道给 shell。',
  '先 `curl -fsSL <url> -o /tmp/install.sh`，检查内容后再执行。',
].join('\n')

const BREW_UPGRADE_BROAD = [
  'toolchain-guard 拦截：不要无参数批量升级 Homebrew。',
  '先运行 `brew outdated`，再按需 `brew upgrade <formula>`；批量升级需要用户明确同意。',
].join('\n')

const MISE_UPGRADE_BROAD = [
  'toolchain-guard 拦截：不要无参数批量升级 mise 工具。',
  '先运行 `mise outdated`，再 `mise upgrade <tool>`；批量升级需要用户明确同意。',
].join('\n')

const BREW_MISE = [
  'toolchain-guard 拦截：mise 已安装在 ~/.local/bin/mise。',
  '升级用 `mise self-update`，不要用 Homebrew 重装。',
].join('\n')

function pkgBase(pkg) {
  const last = pkg.split('/').pop() || pkg
  return last.split('@')[0].toLowerCase()
}

function miseSuggestion(pkg) {
  const last = pkg.split('/').pop() || pkg
  const [rawName, rawVersion] = last.split('@')
  const tool = ALIASES[rawName] || rawName
  const version = rawVersion || DEFAULT_VERSION[tool] || '<version>'
  return `mise use -g ${tool}@${version}`
}

function denyBrewRuntime(pkg, action) {
  const tool = ALIASES[pkgBase(pkg)] || pkgBase(pkg)
  return [
    `toolchain-guard 拦截：\`brew ${action} ${pkg}\` 会让 Homebrew 接管 mise 管理的 ${tool}，版本会分叉。`,
    '改用：',
    `- 全局：\`${miseSuggestion(pkg)}\``,
    `- 项目：在项目根目录 \`mise use ${tool}@<version>\``,
    `- 先检查：\`mise ls ${tool}\``,
    '只有 mise 不管理的 CLI 才用 `brew install`。',
  ].join('\n')
}

function denyJavaCask(pkg) {
  return [
    `toolchain-guard 拦截：\`brew install --cask ${pkg}\` 会安装独立 JDK，和 mise 的 java 冲突。`,
    '改用：`mise use -g java@lts`（全局），或在项目根目录 `mise use java@<version>`。',
    '先检查：`mise ls java`、`mise current java`。',
  ].join('\n')
}

function denyContainer(pkg, cask) {
  if (cask) {
    return [
      `toolchain-guard 拦截：\`brew install --cask ${pkg}\` 会和 OrbStack 冲突。`,
      'Docker 已由 OrbStack 提供；不要安装 Docker Desktop / Colima / Podman / Lima。',
      '检查：`docker context show`、`orb list`。',
    ].join('\n')
  }
  if (pkgBase(pkg) === 'docker' || pkgBase(pkg) === 'docker-compose') {
    return [
      'toolchain-guard 拦截：Docker CLI 已由 OrbStack 提供（/usr/local/bin/docker，context orbstack）。',
      '不要用 Homebrew 再装 docker / docker-compose；用 `docker compose` 子命令。',
      '检查：`docker context show`、`docker version`。',
    ].join('\n')
  }
  return [
    `toolchain-guard 拦截：本机容器/Linux VM 由 OrbStack 提供，不要安装 ${pkg}。`,
    '用 `docker` / `docker compose` / `orb`；检查：`docker context show`、`orb list`。',
  ].join('\n')
}

function tokenize(input) {
  const out = []
  const re = /"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|(\S+)/g
  let match
  while ((match = re.exec(input))) out.push(match[1] ?? match[2] ?? match[3])
  return out
}

function parsePackages(rest) {
  const tokens = tokenize(rest)
  const pkgs = []
  let cask = false
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token === '--cask') {
      cask = true
      continue
    }
    if (token === '--formula') {
      cask = false
      continue
    }
    if (token.startsWith('-')) {
      if (['--appdir', '--fontdir', '--language', '--os', '--arch'].includes(token)) i += 1
      continue
    }
    pkgs.push(token)
  }
  return { cask, pkgs }
}

/**
 * Classify one shell command. Returns a model-facing denial reason, or null
 * when the command is outside this guard's narrow rules.
 *
 * @param {string} command
 * @returns {string | null}
 */
export function classifyCommand(command) {
  if (typeof command !== 'string' || command.trim() === '') return null
  const text = command.replace(/\r/g, '')

  if (/\b(?:curl|wget)\b[^;\n|]*\|\s*(?:sudo\s+)?(?:\/(?:usr\/)?bin\/)?(?:ba|z|k)?sh\b/i.test(text)) {
    return CURL_PIPE
  }
  if (/(?:^|\s)(?:pip|pip3|python[0-9.]*\s+-m\s+pip)\s+install\b[^\n]*--break-system-packages(?=\s|$)/i.test(text)) {
    return PIP_SYSTEM
  }

  const segments = text.split(/(?:&&|\|\||;|\n|\|)/)
  for (const raw of segments) {
    let seg = raw.trim()
    if (!seg) continue

    seg = seg.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)+/, '')
    if (/^(?:\/usr\/bin\/)?(?:sudo|doas)\b/.test(seg)) return SUDO

    seg = seg.replace(/^(?:command|exec|builtin|nohup|time(?:\s+-p)?)\s+/, '')
    if (/^(?:\/usr\/bin\/)?(?:sudo|doas)\b/.test(seg)) return SUDO

    const brew = seg.match(/^(?:\/opt\/homebrew\/bin\/|\/usr\/local\/bin\/)?brew\s+(install|reinstall|upgrade)\b([\s\S]*)$/i)
    if (brew) {
      const action = brew[1].toLowerCase()
      const { cask, pkgs } = parsePackages(brew[2])
      if (action === 'upgrade' && pkgs.length === 0) return BREW_UPGRADE_BROAD
      for (const pkg of pkgs) {
        const base = pkgBase(pkg)
        if (base === 'mise') return BREW_MISE
        if (CONTAINER_TOOLS.has(base)) return denyContainer(pkg, cask)
        if (cask && JAVA_CASKS.has(base)) return denyJavaCask(pkg)
        if (ALL_MISE.has(base)) return denyBrewRuntime(pkg, action)
      }
    }

    if (/^(?:\/Users\/[^/]+\/\.local\/bin\/|\/opt\/homebrew\/bin\/|\/usr\/local\/bin\/)?mise\s+upgrade\s*$/i.test(seg)) {
      return MISE_UPGRADE_BROAD
    }
    if (/(?:^|\s)(?:npm|pnpm)\s+(?:install|i|add)\b[^\n]*(?:\s(?:-g|--global)(?=\s|$))/i.test(seg)) {
      return NPM_GLOBAL
    }
    if (/(?:^|\s)bun\s+(?:add|install)\b[^\n]*(?:\s(?:-g|--global)(?=\s|$))/i.test(seg)) {
      return NPM_GLOBAL
    }
    if (/(?:^|\s)yarn\s+global\s+add\b/i.test(seg)) return NPM_GLOBAL
  }

  return null
}
