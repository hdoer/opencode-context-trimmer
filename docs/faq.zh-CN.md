<div align="center">

# ❓ 常见问题

**简体中文** · [English](./faq.md) · [返回 README](../README.zh-CN.md)

</div>

---

点开问题查看答案。

<a id="v1"></a>
<details>
<summary><b>我用的是 OpenCode V1，怎么安装？</b></summary>

<br/>

> **注意：** 0.3.0 及以后的版本只能在 OpenCode V2 上运行。V1（1.x）请安装 **0.2.x**，这是最后一个基于
> V1 插件 API 的版本，之后不再更新。可用 `opencode --version` 查看你的版本。

0.2.x 不需要额外安装依赖，`@opencode-ai/plugin` 和 `@opencode-ai/sdk` 由 V1 运行时提供。

**方式一：npm 包**

在 V1 的 `plugin` 数组里锁定版本。只写包名会装上最新版，V1 加载不了。

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["opencode-context-trimmer@0.2.2"]
}
```

V1 会缓存 npm 插件，启动时不会再去 npm 检查。改了版本后，清掉缓存再重启 opencode：

```bash
rm -rf ~/.cache/opencode/packages/opencode-context-trimmer*
```

**方式二：本地文件**

检出最后一个 V1 提交，把入口文件和同名目录一起复制到 V1 的插件目录：

```bash
git checkout v0.2.3
mkdir -p ~/.config/opencode/plugin
cp -R context-trimmer.ts context-trimmer ~/.config/opencode/plugin/
```

**确认已加载**

安装后重启 opencode。V1 下插件日志写在 opencode 自己的日志文件里：

```bash
grep "\[context-trimmer\]" ~/.local/share/opencode/log/opencode.log
```

0.2.x 的完整文档见 tag `v0.2.3` 下的 README。

</details>

<a id="upgrade"></a>
<details>
<summary><b>怎么从 0.2.x 升级？</b></summary>

<br/>

0.2.x 只能在 OpenCode V1 上运行。升级到 OpenCode V2 后，先移除旧版，再按
[README](../README.zh-CN.md#安装) 安装新版。

| 旧版安装方式 | 要删除的内容 |
|---|---|
| npm 包 | 配置里的 `"plugin": ["opencode-context-trimmer"]` |
| 本地文件 | `~/.config/opencode/plugin/context-trimmer.ts` 和同目录下的 `context-trimmer/` |

> **警告：** V2 仍会读取 V1 的 `plugin` 键。不删掉这一项，V2 会继续加载旧版并报错。

配置文件 `context-trimmer.json` 不用改。升级后有两处行为变化：

| | 0.2.x（V1） | 0.3.0+（V2） |
|---|---|---|
| 日志位置 | `opencode.log` | `context-trimmer.log`（同在 `~/.local/share/opencode/log/`） |
| `context_recall` 检索范围 | 完整历史 | 最近一次压缩之后的消息，更早的内容通过压缩摘要检索 |

</details>

<a id="load-error"></a>
<details>
<summary><b>加载报错 "Plugin must export a default definition…"</b></summary>

<br/>

完整报错：

```text
Plugin must export a default definition with an id and an effect or setup function.
```

这说明 OpenCode V2 加载到了 0.2.x 的旧版，它用的是 V1 插件 API。按
[怎么从 0.2.x 升级？](#upgrade) 移除旧版即可。

</details>
