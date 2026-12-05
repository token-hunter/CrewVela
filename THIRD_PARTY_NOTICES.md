# 第三方声明

## 代码文件图标

语言和开发格式图标来自 [Devicon v2.18.0](https://github.com/devicons/devicon/tree/v2.18.0) 及 Python、TypeScript 的官方品牌素材。来源、商标说明和 MIT 许可原文见 [devicon-LICENSE.txt](THIRD_PARTY_NOTICES/devicon-LICENSE.txt)。

## Phosphor Icons

界面中的通用图标及 `src/assets/neutral-agents/*.svg` 来自 [Phosphor Icons](https://github.com/phosphor-icons/react)，当前锁定版本为 `@phosphor-icons/react` 2.1.10。中性会话图标通过 `node scripts/generate-neutral-agent-icons.mjs` 生成；图标轮廓来自该库，颜色与运行时的对应关系由 CrewVela 设置，不是厂商品牌标识。

Copyright (c) 2020 Phosphor Icons

采用 MIT 许可证，完整原文见 [phosphor-icons-LICENSE](THIRD_PARTY_NOTICES/phosphor-icons-LICENSE)。

## Claude Agent SDK

聊天功能的 Claude 辅助进程使用 Anthropic 发布的 `@anthropic-ai/claude-agent-sdk`。© Anthropic PBC. All rights reserved. 适用条款见 [Claude Code 法律与合规说明](https://code.claude.com/docs/en/legal-and-compliance)。

## Calamine

Excel 预览使用 [Calamine](https://github.com/tafia/calamine)。

```text
The MIT License (MIT)

Copyright (c) 2016 Johann Tuffe

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.  IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## 其他随附许可

- 本地语音识别使用 [transcribe.cpp 0.4.1](https://github.com/handy-computer/transcribe.cpp/releases/tag/v0.4.1) 和 [CPAL](https://github.com/RustAudio/cpal)。原生运行库与其随附的许可文件来自上游发布包。按需下载的 [SenseVoiceSmall GGUF 模型](https://huggingface.co/handy-computer/SenseVoiceSmall-gguf) 适用模型卡列出的条款。

- Markdown 显示使用 [react-markdown](https://github.com/remarkjs/react-markdown) 与 [remark-gfm](https://github.com/remarkjs/remark-gfm)，及其解析依赖；原始许可与声明见 [markdown-LICENSES.txt](THIRD_PARTY_NOTICES/markdown-LICENSES.txt)。

- 模型 SVG 图标（智谱、DeepSeek、MiniMax）来自 [Lobe Icons](https://github.com/lobehub/lobe-icons)，Copyright (c) 2023 LobeHub，MIT 许可原文见 [lobe-icons-LICENSE](THIRD_PARTY_NOTICES/lobe-icons-LICENSE)。

- 配额适配器：[来源说明](THIRD_PARTY_NOTICES/provider-quota.md)及 [CC Switch 许可证](THIRD_PARTY_NOTICES/cc-switch-LICENSE)。
- portable-pty：[随源码保留的许可证](src-tauri/vendor/portable-pty/LICENSE.md)。

依赖各自附带的许可证继续适用。上述文件也通过 Tauri 资源配置随新构建的安装包分发；直接分发未捆绑 EXE 时，应同时提供这些许可文件。
