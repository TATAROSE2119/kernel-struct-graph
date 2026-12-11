# Kernel Struct Graph

[English](README.md) | [简体中文](README.zh-CN.md)

面向 Linux 内核、驱动及大型 C 项目的 VS Code 结构体交互式可视化插件，在右侧辅助边栏直观查看结构体嵌套、指针关系与真实内存布局。

**MIT 许可证 · VS Code 1.106+ · 内置 libclang 18**

![Kernel Struct Graph — 深色主题](media/struct-map-preview.png)

## 解决什么问题

阅读 Linux 内核等大型 C 代码库时，常常需要在数十个头文件间反复跳转并在脑中拼凑信息：

- **复杂的结构体关系**：难以快速区分值内嵌成员与外部指针引用、共享目标节点及循环引用。
- **不可见的真实内存布局**：结构体大小、对齐、位偏移和内部 Padding 依赖目标架构与 `CONFIG_*` 宏，仅看头文件源码无法判断。
- **跨文件前向声明与多布局变体**：不同翻译单元或 `#ifdef` 条件编译下，同名结构体可能存在不同的字段布局。

在 `.c` / `.h` 文件中右击任意结构体类型、变量或成员表达式，选择 **View Struct Map**，即可一键生成可交互的结构体关系图与内存布局视图。

## 基本原理

```text
C / H 源码 + compile_commands.json
        │
        ▼  (1) 提取编译上下文（目标 ABI、头文件搜索路径、CONFIG_* 宏）
内置 libclang 18 Python 解析进程
        │
        ▼  (2) 解析 Clang AST 与精确内存布局 + 可选 SQLite 工作区索引
VS Code Webview 交互画布（React Flow）
        │
        └─► 原地展开内嵌结构体 · 指针关系图 · 内存布局与 Padding · PNG/SVG 导出
```

1. **还原真实编译上下文**：读取项目的 `compile_commands.json`（结合 Kbuild 依赖记录与可选的受信任 GCC 交叉编译器探测），还原当前文件对应的目标架构、头文件目录与宏定义。
2. **基于 Clang AST 的真实解析**：通过插件内置的 **libclang 18** 驱动本地 Python 解析进程，直接从编译器前端获取准确的字段类型、大小、对齐、位偏移和 Padding，而非正则猜测。
3. **区分编译配置的持久化索引**：可选将工作区翻译单元索引到 SQLite，支持跨文件解析前向声明、对比同名结构体的不同布局变体，并提取 `container_of`、链表宿主与回调绑定等源码证据。
4. **交互式展示与导出**：内嵌成员在父卡片内就地展开并显示局部/外层双偏移，指针目标通过自动防交叉的直角折线连接；界面随 VS Code 深色 / 浅色 / 高对比度主题自动切换，支持将当前视图原样导出为 PNG / SVG 或直接复制到剪贴板。

![Kernel Struct Graph — 浅色主题](media/struct-map-light.png)

## 快速开始

1. **安装插件**：在源码所在环境从 [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=TATAROSE.kernel-struct-graph) 安装（或通过对应平台的 VSIX 安装）。
2. **环境依赖**：扩展宿主需具备 **Python 3.9+** 和 **Clang 驱动**（`clang`）。插件已内置 libclang 18 及其 Python 绑定，无需额外执行 `pip` 或安装 Node.js。
3. **检查环境**：在命令面板运行 **Kernel Struct Graph: Check Parser Environment** 确认解析环境正常。
4. **开始使用**：
   - 在 `.c` / `.h` 源码中右击结构体、变量或成员表达式，选择 **View Struct Map**。
   - 点击 **▸ / ▾** 原地展开内嵌结构体，点击 **→** 展开指针目标，通过 **Fields / Memory Layout** 切换视图。
   - 点击 **Export Image** 或 **Copy Image** 导出/复制当前图；无本地依赖时也可运行 **Open Demo Graph** 查看示例图。
   - 阅读 Linux 内核源码前，可先生成编译数据库：
     ```bash
     python3 scripts/clang-tools/gen_compile_commands.py -o compile_commands.json
     ```

## 支持平台

| 扩展宿主环境 | 安装包目标 |
| --- | --- |
| Linux / WSL（x64，glibc） | `linux-x64` |
| Linux（ARM64，glibc） | `linux-arm64` |
| macOS（Intel / Apple Silicon） | `darwin-x64` / `darwin-arm64` |

> Windows 用户可通过 **WSL** 或 **Remote SSH** 连接 Linux 工作区使用。安装包架构仅取决于扩展宿主，与待分析 C 项目的目标架构无关（例如 Linux x64 宿主可直接分析 ARM 32 位内核代码）。

## 文档与许可证

- [开发指南](docs/DEVELOPMENT.zh-CN.md) · [更新日志](CHANGELOG.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
- 项目代码采用 [MIT 许可证](LICENSE)，内置 libclang 遵循 Apache 2.0 with LLVM Exceptions。
