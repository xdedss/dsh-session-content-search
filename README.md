# DSH session search

[简体中文](#简体中文)

Search the current DeepSeek Harness conversation from the right sidebar. Results update as you type and show a highlighted excerpt, the record time, the author role, and the content type.

## Install

Compatible with DeepSeek Harness `0.2.2-rc.5`, `0.3.0-rc.1`, and `0.3.0-rc.2` on Desktop and Web. The bundle runs directly from the source directory.

The session search workflow was tested on `0.3.0-rc.1`, including the keyboard shortcut and jumping to a result. The plugin was also tested successfully on `0.3.0-rc.2`.

1. Download or clone this repository.
2. In DSH, open **Plugins → Add plugin** and select the local directory that contains [package.json](package.json).
3. Install and enable the bundle.
4. Open a session and select **Search this session** from the right-sidebar tool page. Use **+** in the sidebar tab strip to open the tool page when another tab is active.

## Search

- With a DSH conversation in focus, press **Ctrl+F** on Windows or Linux, or **⌘F** on macOS, to open the sidebar search and focus its input. Press it again in the search panel to return focus to the field.
- In Web, the shortcut takes the place of browser Find when the browser lets the focused conversation handle the keypress. On Windows and macOS Desktop, a DSH application shortcut assigned to the same keys in Settings takes precedence.
- Enter a word or phrase to search the current session as older history loads.
- **All** is selected by default. Choose **User** or **Assistant** to narrow the results by the displayed role.
- The initial scope is user input and assistant message text. **Include reasoning** adds assistant reasoning. **Include tools** adds assistant tool calls and results labeled **Tool**. To find those tool results, use **All** with **Include tools** enabled.
- Select a result to jump to its message, reasoning block, or tool card if it is already loaded in Chat. A keyword visible in Chat is highlighted briefly. Results that cannot be shown in the current Chat window open a highlighted sidebar preview with nearby text from the search history when available.
- **Older results not loaded in Chat** marks the first match before the loaded Chat window. In an older result’s preview, **Force jump to original** loads the intervening history and opens the match in Chat. This can make a long conversation noticeably slow. Closing the preview during the jump stops navigation, while history loading can continue.
- The interface follows the English or Simplified Chinese language setting in DSH.

## Development

[client.js](client.js) registers the sidebar tab, reads the selected session via DSH's history API, and matches text in the client. [cordis.patch.yml](cordis.patch.yml) registers the bundle. Plugin inventory labels live in [the English locale](locale/en.json) and [the Chinese locale](locale/zh.json).

Use Node.js to check the bundle syntax.

```sh
node --check client.js
node --check index.js
```

For a manual check, search a long conversation for a keyword that appears in both recent and older messages. Check the separator, jump to a recent result, and preview a result below the separator. Use **Force jump to original** and check that Chat opens the match and the separator moves after the Chat window expands.

## License

Licensed under the [MIT License](LICENSE).

## 简体中文

「搜索当前会话」是 DeepSeek Harness 的右侧栏插件。边输入边搜索，结果逐条显示命中片段、高亮关键词、记录时间、角色和内容类型。

### 安装

插件兼容 DeepSeek Harness `0.2.2-rc.5`、`0.3.0-rc.1` 和 `0.3.0-rc.2` 的桌面端及 Web 端，可以直接从源码目录运行。

已在 `0.3.0-rc.1` 上实测会话搜索流程，包括快捷键和结果跳转。插件也已在 `0.3.0-rc.2` 上通过实测。

1. 下载或克隆此仓库。
2. 在 DSH 中打开 **插件 → 添加插件**，选择包含 [package.json](package.json) 的本地目录。
3. 安装并启用插件。
4. 打开一个会话，在右侧栏工具页选择 **搜索当前会话**。如果右侧栏正在显示其他标签，点标签栏里的 **＋** 打开工具页。

### 使用

- 焦点在 DSH 会话内时，Windows 和 Linux 上按 **Ctrl+F**，macOS 上按 **⌘F**，即可打开侧栏搜索并聚焦输入框。在搜索面板内再按一次会回到输入框。
- Web 端收到浏览器允许页面接管的按键时，会打开会话搜索，取代浏览器的本页查找。在 Windows 和 macOS 桌面端，DSH 设置中已有的同键绑定优先生效。
- 输入词或短语即可搜索当前会话，更早的记录会分页加入结果。
- 角色默认选中 **全部**。切换到 **用户** 或 **助手** 即可只查看该角色的命中。
- 搜索默认覆盖用户输入和助手正文。**包含思考** 会加入助手的思考文本。**包含工具记录** 会加入助手发起的工具调用和标为 **工具** 的结果。查找工具结果时，选择 **全部** 并开启 **包含工具记录**。
- 点击命中项时，若对应消息、思考块或工具卡片已在 Chat 中加载，会直接跳转并短暂高亮可见的关键词。当前 Chat 窗口无法显示的命中会在侧栏打开高亮预览，并显示搜索历史中可用的附近正文。
- **以下结果尚未加载到 Chat** 标出加载范围之外的第一条旧结果。在旧结果的预览中点击 **强制跳转到原文**，会加载中间的历史记录并在 Chat 中定位命中。长对话可能因此明显卡顿。跳转期间关闭预览会停止定位，已开始的历史加载可能继续。
- 界面跟随 DSH 的中英文语言设置。

### 开发

[client.js](client.js) 接入右侧栏，使用 DSH 的会话历史接口读取当前会话，在客户端完成文本匹配。[cordis.patch.yml](cordis.patch.yml) 注册插件。插件列表文案位于[英文资源](locale/en.json)和[中文资源](locale/zh.json)中。使用 Node.js 运行上面的语法检查。界面验收时，在长会话里搜索同时出现在新旧消息中的关键词，检查分界线、近期结果跳转和旧结果预览，再强制跳转到旧结果，确认 Chat 定位成功且分界线随加载范围移动。

### 许可证

采用 [MIT 许可证](LICENSE)。
