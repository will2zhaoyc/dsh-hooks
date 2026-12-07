# Sourced by non-interactive bash through BASH_ENV when dsh-hooks is active.
# Activate mise only when the current directory or an ancestor has a mise config,
# so plain shell calls outside projects keep the inherited environment unchanged.
__dsh_mise_bash_env() {
  command -v mise >/dev/null 2>&1 || return 0
  d=$PWD
  while [ -n "$d" ] && [ "$d" != "/" ]; do
    if [ -f "$d/.mise.toml" ] || [ -f "$d/mise.toml" ] || [ -f "$d/.tool-versions" ]; then
      eval "$(mise activate bash 2>/dev/null)"
      return 0
    fi
    d=$(dirname "$d")
  done
}
__dsh_mise_bash_env
unset -f __dsh_mise_bash_env
