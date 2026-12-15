# DSH Weixin Web

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供微信 iLink 通道。插件把微信消息接入独立的 DSH 会话，并在 DSH Web 侧边栏中提供扫码登录、机器人管理和消息列表。

![DSH 原生微信入口](docs/assets/dsh-native-weixin.png)

## 功能

- 在 DSH Web 侧边栏提供原生微信管理面板和扫码登录。
- 支持绑定多个微信机器人，并可改名、暂停、恢复、重新登录或解绑。
- 每个微信联系人使用独立的 DSH 会话，并统一归入「微信」工作区。
- 可为每个机器人设置人设、模型和预设。
- 支持文字、图片、多图、文件、视频、语音转写和引用消息。
- 支持主动推送、广播，以及向微信发送图片、视频和文件。
- 自动保存机器人凭据、会话映射、消息预览和接收游标。
- 从 0.1.x 升级时自动迁移旧版机器人和会话数据。

## 安装与使用

需要 Node.js 20.3 或更高版本，以及可以正常运行的 DSH Web profile。

### 安装插件

部署时固定到已经发布的版本标签，不要跟踪 `main`：

```bash
dsh plugin --profile web add github:agi-redtea/dsh-weixin-web#v0.3.2
```

把 `v0.3.2` 换成目标标签。标签必须已经存在于仓库，已发布的版本可以在 GitHub Releases 里查看。标签形如 `vX.Y.Z`，与 `package.json` 的 `version` 一致，并对应 `CHANGELOG.md` 里的 `## X.Y.Z`。向仓库推送这样的标签后，发布工作流会再跑一遍检查，并用更新日志的对应小节创建 GitHub Release。

省略 `#vX.Y.Z` 会安装 `main` 上的最新提交。后续合并会直接改变已安装的插件，因此只适合本地试改，不适合部署。

pnpm 10 或更高版本可能会阻止 Git 依赖执行构建脚本。出现 `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED` 时，可以在 DSH 插件安装界面选择“允许这些脚本并重试”，或者把 pnpm 报错里给出的那一行键加到 Web profile 的 `pnpm-workspace.yaml` 中：

```yaml
allowBuilds:
  "dsh-weixin-web@https://codeload.github.com/agi-redtea/dsh-weixin-web/tar.gz/<提交哈希>": true
```

然后重新执行安装命令。注意以下两点：

- pnpm 12 只认报错里打印的完整键（包名加上该版本对应提交的下载地址），只写 `dsh-weixin-web: true` 不生效。键里含有冒号，要像上面这样用引号括起来。
- 这个键绑定到具体提交，所以每次升级到新版本都要换成新报错里给出的键。旧版本的键可以删掉。

安装完成后启动或重启 DSH：

```bash
dsh web --port 3080
```

### 回滚

用上一枚已发布标签重新安装，然后重启 DSH Web。重新安装只更换代码；当前进程要重启后才会加载该版本。

```bash
dsh plugin --profile web add github:agi-redtea/dsh-weixin-web#vX.Y.Z
dsh web --port 3080
```

`vX.Y.Z` 是要退回的标签，以 GitHub Releases 中的上一枚为准。例如当前部署是 `v0.3.2`，就把命令里的标签换成它的前一个版本（`v0.3.1`），再执行 `dsh web`。

### 登录微信

1. 打开 DSH Web。
2. 点击左侧栏的 **微信**。
3. 点击添加机器人并使用手机微信扫码。
4. 登录成功后，微信联系人发送的消息会自动进入对应的 DSH 会话。

### 机器人设置

在微信面板中打开机器人卡片的 **设置**：

- **人设**：为该机器人追加专属系统提示。
- **模型**：指定该机器人的会话使用哪个模型；选择“跟随 DSH 默认”可恢复默认模型。
- **预设**：应用于之后创建的新对话。
- **开始新对话**：为指定联系人新建会话，旧会话仍保留在「微信」工作区。

### 收发媒体

- 收到的图片会先保存到微信工作区的 `weixin-images/` 下，再按模型能力交给模型：能看图就直接看，看不了就给保存路径；只发图片且模型看不了图时，会先回复确认，等用户发来文字再一起处理。
- 收到的文件和视频存到微信工作区的 `weixin-files/<联系人>/<日期>/` 下，保留原文件名，模型拿到保存路径后用文件工具读取。
- 以文件形式发来的图片（jpg、png、gif、webp）按图片处理。
- 多选发图会合成一轮处理、只回一次。
- 语音使用微信服务端提供的转写文字，不进行本地语音识别。
- 模型可调用 `send_weixin_file` 向当前微信联系人发送图片、视频或文件。
- `push_weixin` 可主动发送文字；指定 `file` 时可以同时发送一个文件。
- 单个媒体默认不超过 20MB。

### 可选配置

在 Web profile 的 `cordis.patch.yml` 中覆盖插件配置：

```yaml
- insert:
    - id: weixin
      name: dsh-weixin-web
      config:
        replyMode: full
        maxChunk: 1500
        maxMediaBytes: 20971520
```

常用配置：

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `stateDir` | `$DSH_HOME/dsh-weixin-web` | 凭据和会话状态目录 |
| `cwd` | `stateDir/workspace` | 微信会话工作目录 |
| `replyMode` | `full` | `full` 回发整轮文本；`last` 只回最后一条 |
| `replyFormat` | `plain` | `plain` 把模型写的 Markdown 转成微信易读的纯文本（标题变【】、列表变 •、表格逐行列出）；`markdown` 原样发送 |
| `replyTimeoutMs` | `900000` | 单轮回复超时时间，单位为毫秒 |
| `approvalPolicy` | `never` | 微信会话的工具审批策略 |
| `maxChunk` | `1500` | 单条微信消息最大字符数 |
| `sendIntervalMs` | `2000` | 两条发送之间的最小间隔，单位为毫秒 |
| `maxMediaBytes` | `20971520` | 单个媒体文件的大小上限 |
| `imageMode` | `auto` | 收到的图片一律先存到工作区的 `weixin-images/<联系人>/<日期>/` 下；`auto` 模型能看图就交给模型看，看不了就只给保存路径；`file` 一律只给保存路径 |
| `inboundMergeMs` | `3000` | 连发合并窗口，单位为毫秒：多选发图等连续的纯图片、文件、视频在窗口内合成一轮处理、只回一次；紧跟着发来的文字会立即连同它们一起处理；`0` 表示不合并 |
| `typingKeepaliveMs` | `3000` | 思考期间「正在输入」的续发间隔，单位为毫秒，最小 `1000`；越短越不容易闪断，但请求越多 |

## License

MIT
