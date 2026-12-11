<div align="center">

# ❓ FAQ

[简体中文](./faq.zh-CN.md) · **English** · [Back to README](../README.md)

</div>

---

Click a question to see the answer.

<a id="v1"></a>
<details>
<summary><b>I use OpenCode V1. How do I install it?</b></summary>

<br/>

> **Note:** Version 0.3.0 and later only run on OpenCode V2. On V1 (1.x), install **0.2.x**,
> the last release written for the V1 plugin API. It receives no further
> updates. Check your version with `opencode --version`.

0.2.x needs no extra dependencies: `@opencode-ai/plugin` and `@opencode-ai/sdk`
come with the V1 runtime.

**Option 1: npm package**

Pin the version in the V1 `plugin` array. A bare package name pulls the latest
version, which V1 cannot load.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["opencode-context-trimmer@0.2.2"]
}
```

V1 caches npm plugins and does not re-check npm on startup. After changing the
version, clear the cached copy and restart opencode:

```bash
rm -rf ~/.cache/opencode/packages/opencode-context-trimmer*
```

**Option 2: local file**

Check out the last V1 commit and copy the entry file together with its directory
into V1's plugin directory:

```bash
git checkout 126325b
mkdir -p ~/.config/opencode/plugin
cp -R context-trimmer.ts context-trimmer ~/.config/opencode/plugin/
```

**Confirm it loaded**

Restart opencode after installing. On V1 the plugin logs into opencode's own log
file:

```bash
grep "\[context-trimmer\]" ~/.local/share/opencode/log/opencode.log
```

The full 0.2.x documentation is in the README at commit `126325b`.

</details>

<a id="upgrade"></a>
<details>
<summary><b>How do I upgrade from 0.2.x?</b></summary>

<br/>

0.2.x only runs on OpenCode V1. Once you are on OpenCode V2, remove the old
install, then install the new version as described in the
[README](../README.md#installation).

| Old install | What to delete |
|---|---|
| npm package | The `"plugin": ["opencode-context-trimmer"]` entry in your config |
| Local file | `~/.config/opencode/plugin/context-trimmer.ts` and the `context-trimmer/` directory next to it |

> **Warning:** V2 still reads the V1 `plugin` key. If you leave that entry in place, V2 keeps
> loading the old version and fails.

Your `context-trimmer.json` config file works unchanged. Two things behave
differently after the upgrade:

| | 0.2.x (V1) | 0.3.0+ (V2) |
|---|---|---|
| Log file | `opencode.log` | `context-trimmer.log` (both in `~/.local/share/opencode/log/`) |
| `context_recall` search range | Full history | Messages since the latest compaction; earlier content is searchable through the compaction summary |

</details>

<a id="load-error"></a>
<details>
<summary><b>Loading fails with "Plugin must export a default definition…"</b></summary>

<br/>

The full message:

```text
Plugin must export a default definition with an id and an effect or setup function.
```

OpenCode V2 is loading a 0.2.x copy, which uses the V1 plugin API. Remove it as
described in [How do I upgrade from 0.2.x?](#upgrade).

</details>
