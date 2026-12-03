# Kernel Struct Graph 开发指南

使用说明：[English](../README.md) | [简体中文](../README.zh-CN.md)。插件界面统一使用英文。

面向 Linux 内核源码阅读和驱动开发：在 C 源码中右击结构体类型名、变量或成员，选择 **View Struct Map**，在 VS Code **右侧辅助侧边栏**查看字段、关系和内存布局。v0.10 增加 Linux 与 macOS 的 x64 / ARM64 平台包、原生运行环境检查和 Mac SDK 发现，保留增量索引、内核关系分析及图片导出 / 复制。

## 安装后使用

1. 使用 **Extensions: Install from VSIX...** 安装匹配扩展宿主的 `artifacts/kernel-struct-graph-0.10.0-<target>.vsix`，然后重载窗口。平台选择见下表；WSL 使用 Linux 包。
2. 用 VS Code **1.106 或更新版本**打开源码目录，例如 `/path/to/linux`。环境需要 Python 3.9+ 和 Clang 驱动，安装包自带 libclang 18.1.1 绑定及共享库。
3. 打开 `.c` 或 `.h` 文件，将光标放在结构体类型名、变量名或成员名上，也可选中 `pdev->dev` 这样的完整表达式，右键选择 **View Struct Map**。
4. 图形显示在右侧 **Struct Map** 中。点击嵌入字段的 **▸** 在父级内部展开；点击指针字段的 **→** 查看目标类型；切换 **Fields / Memory Layout** 查看字段或内存布局。

头文件首次分析可能需要选择包含它的 C 文件及编译配置；后续右键查看会复用适用于当前文件的最近上下文。需要改变配置时运行 **Analyze Current C File**。在没有结构体名称的空白位置调用命令，可从列表选择类型。首次打开空侧边栏会显示使用说明。

每个节点的 **Show only** 区域可多选 **Structs / Pointers / Callbacks / Values / Arrays / Bitfields / Unions**，旁边的数字为该类型的字段总数。点击“All”恢复完整展示，取消最后一个选项也会恢复全部。结构体分类对应按值嵌入的成员，结构体指针归入指针，数组成员归入数组。各节点的筛选相互独立，并在隐藏、恢复侧边栏时保留。

v0.5.1 修复了 WSL / SSH 窗口右键菜单被隐藏的问题：菜单按 `.c` / `.h` 扩展名显示，不再限定 UI 资源必须使用 `file` 地址。Restricted Mode 中也能看到入口，点击解析时会说明需要先信任工作区；本地解析的信任检查仍由扩展端执行。

## Linux、WSL 与 macOS

| 扩展宿主环境 | 安装包 target | 原生库 |
| --- | --- | --- |
| 原生 Linux / WSL，Intel 或 AMD 64 位 | `linux-x64` | ELF x86_64 `libclang.so` |
| 原生 Linux，ARM64 | `linux-arm64` | ELF AArch64 `libclang.so` |
| macOS，Intel | `darwin-x64` | Mach-O x86_64 `libclang.dylib` |
| macOS，Apple Silicon | `darwin-arm64` | Mach-O ARM64 `libclang.dylib` |

安装包取决于**扩展运行的位置**：在 Mac 上通过 Remote SSH 连接 Linux 时，解析运行在 Linux，安装 Linux 包；Mac 本地打开源码则安装 Darwin 包。Windows 连接 WSL 同样使用 WSL 内的 Linux 包。Marketplace 支持按平台分发，参见[官方平台包说明](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#platform-specific-extensions)。当前 Linux 包面向 glibc 发行版，不包含 Alpine/musl 或 Windows 原生包。

Ubuntu / Debian / WSL 使用者安装基础工具：

```bash
sudo apt-get install python3 clang
```

macOS 使用者安装 Python 3.9+ 和 Xcode Command Line Tools：

```bash
xcode-select --install
brew install python
```

插件会在 GUI 应用的 PATH 之外查找 `/opt/homebrew` 和 `/usr/local` 的 Python、LLVM 18，以及系统 Clang。可选安装 `brew install llvm@18` 来使用与内置 libclang 18 配套的 builtin headers；也可显式设置 `pythonPath`、`clangPath`。普通 C 文件在 Mac 上解析时会通过 `xcrun --show-sdk-path` 补充 SDK；显式 Linux target 或 `-nostdinc` 的内核解析不会加入 Mac SDK。Python 与原生库必须是相同架构；混用 ARM64 VS Code 与 Rosetta Python 时会提示修正。

安装后运行 **Check Parser Environment**。报告显示实际扩展宿主系统 / CPU、所选 Python 和 Clang、加载的库路径、SDK 参数，以及最小结构体解析结果。没有项目 `.venv` 的安装环境也可通过系统 Python 加载包内绑定。

在 macOS 本地阅读 Linux 内核时，需要当前源码对应的生成头文件和编译数据库，其中 `directory`、源文件和 include 路径必须在 Mac 上有效。普通 Linux 机器上的绝对路径不能直接沿用。插件从显式 target、交叉编译器名称或明确的 x86 / arm64 Kbuild 参数确定目标；无法确定时要求在 `clangArgs` 设置 `--target`，例如 `--target=x86_64-unknown-linux-gnu`，不会默认按 Mac ABI 计算内核布局。直接连接已配置好的 Linux 工作区也可使用这些功能。

结构图、Clang 布局、索引、关系分析、PNG/SVG 导出和图片复制属于各平台核心功能。GCC 对象符号参考校验需要对应目标的编译器与 GNU 风格 nm，pahole 校验需要支持该产物的 pahole；这些可选工具在平台上不可用时返回 `unavailable`，不阻止核心解析，也不记为校验通过。

## 多平台构建与验收

```bash
# 当前宿主平台
npm run package
# 指定平台（可以在 WSL 交叉打包）
npm run package -- --target darwin-arm64
npm run package -- --target darwin-x64
npm run package -- --target linux-arm64
# 一次生成四个平台包
npm run package:all
```

构建阶段使用固定版本、文件名和 SHA256 的 PyPI wheel，缓存于 `.runtime-cache/`；按 ELF / Mach-O 文件头验证库的平台和 CPU，包内携带 libclang 许可证及 `runtime.json`。跨平台打包不会执行目标平台的原生库，完成后恢复本机可用的开发运行时。开发构建 `npm run build` 优先复用本机安装的 libclang 18.1.1；发布包使用锁定的 wheel。

```bash
# 对任意平台包校验归档、平台标签、原生库头和内容散列
python3 scripts/verify-package.py artifacts/kernel-struct-graph-0.10.0-darwin-arm64.vsix
# 在匹配的宿主平台实际运行包内环境探针、关系分析、索引与参数追踪
python3 scripts/verify-package.py artifacts/kernel-struct-graph-0.10.0-linux-x64.vsix --smoke
```

`.github/workflows/platforms.yml` 分别在 Linux x64、Linux ARM64、Intel Mac、Apple Silicon Mac 上运行测试、打包、包内解析冒烟测试和 Webview / 图片剪贴板回归，再上传 VSIX。工作流需在仓库的 GitHub Actions 中运行；WSL 上的跨平台归档校验不等于 macOS / ARM64 真机验收。本机可直接验证 Linux x64 包，其他平台的原生执行结果以相应 CI / 真机报告为准。

## 阅读历史与现场恢复

侧边栏顶部的 **Back / Forward** 和 **Reading history** 下拉列表可在当前窗口的阅读记录之间切换。每次从源码打开结构体、打开演示，或切换“Root structure”，都会创建一条记录；列表显示类型名、来源文件、目标架构、翻译单元 / 构建产物及可用的 CONFIG 指纹，用于区分不同编译配置。

返回旧记录会恢复节点展开与折叠、Fields / Memory Layout、文字及类型筛选、字段页码、节点位置、画布平移和缩放。节点之间的“展开关系”操作保存在当前记录中。也可从命令面板运行 **Back in Struct Map / Forward in Struct Map**。

例如：从 `pci_driver` 展开到 `device_driver` 和 `bus_type`，筛选字段并调整画布，再从源码打开 `pci_dev`。点击“Back”，可恢复之前的展开链路及视图；再次点击“Forward”返回 `pci_dev`。返回旧记录后打开新类型，会替换前进方向的分支。

当前保留最近 **20 条**记录。历史使用当时的解析结果，切换时不重新运行 Clang；源码或配置修改后重新执行 **View Struct Map** 可创建更新后的记录。隐藏、重新显示侧边栏仍保留本窗口的历史；**重载 / 关闭 VS Code 窗口会清空历史**。跨重启恢复与书签尚未实现。

完整解析数据保留在扩展端，Webview 只保存每条记录的图形状态；被移出历史的状态会一并清理。

## 从变量和成员查看类型

在函数中点击变量名称，Clang 会按当前位置的作用域与声明类型定位。支持 typedef、指针层数、结构体数组、`.` / `->` 成员以及局部定义的结构体 / 联合体；局部同名变量以其实际声明为准。选中完整成员表达式时，以最后的成员或数组元素确定类型。

例如 `struct pci_dev *pdev`：右击 `pdev` 展示 `struct pci_dev`；右击 `pdev->dev` 中的成员 `dev` 展示 `struct device`。对 `pdev->vendor` 这样的标量成员会提示它不是结构体。仅有前置声明的类型会提示当前编译上下文缺少完整定义。代码被当前 CONFIG / `#if` 排除时无法解析该位置，需要选择实际启用它的编译上下文。

自带 `examples/variable_lookup.c` 是可直接测试的独立样例，包含中文与 emoji 注释、局部变量、typedef、多级指针、数组、成员访问和变量遮蔽。在你的内核源码中，可打开 `drivers/pci/pci-driver.c` 的 `local_pci_probe()`，右击 `pci_dev` 或 `pci_dev->dev` 中的成员 `dev`，分别查看 `pci_dev` 与 `device`。

解析时固定调用命令瞬间的源码内容与选区，将 VS Code 的 UTF-16 字符位置转换为 Clang 使用的 UTF-8 字节位置。没有选区时，光标位于词尾也会定位到对应标识符内。未保存的源码和头文件参与解析与缓存校验。

VS Code 1.106 引入了直接向辅助侧边栏注册视图容器的能力，因此将最低版本设为 1.106。参见[官方发布说明](https://code.visualstudio.com/updates/v1_106#_view-containers-in-secondary-side-bar)。

当前支持编译记录的工作目录、头文件路径、宏定义、强制包含、目标架构和多配置选择；可在选定翻译单元内探索跨头文件关系。提供可重复运行的 Linux 头文件 / GCC DWARF 对照测试。已提供跨翻译单元索引及 DWARF/BTF 布局校验；二进制尚不能导入为完整图形目录。 布局对应实际选择的编译配置。

## 直接阅读 Linux 7.0.9

`linux-7.0.9.code-workspace` 引用相邻的 `/path/to/linux` 目录，使用该目录现有的 `compile_commands.json` 和本插件项目的 Python 虚拟环境。

1. 在 VS Code 中打开插件项目 `/path/to/kernel-struct-graph`，按 F5，选择 **Run with Linux 7.0.9**。
2. 新开发窗口会直接打开内核源码工作区。打开 `include/linux/pci.h`，选中 `pci_driver`。
3. 右键选择 **View Struct Map**。首次在编译上下文列表中搜索并选择 `drivers/pci/pci-driver.c`，结构图会在右侧出现。
4. 画布上在 `pci_driver` 节点内搜索 `driver`，点击 **▸** 展开嵌入成员，再点击内部 `bus` 字段的 **→**。
5. 查看网卡驱动时，打开 `drivers/net/ethernet/intel/e1000e/e1000.h`，选中 `e1000_adapter`，选择上下文 `drivers/net/ethernet/intel/e1000e/netdev.c`。在节点内搜索 `netdev`，可继续展开 `net_device`。

也可以在安装 VSIX 后，通过 `File: Open Workspace from File...` 打开这份工作区。该工作区中的 Python 路径为当前主机 `/path/to/kernel-struct-graph/.venv/bin/python`；在其他主机使用时修改此路径与内核文件夹位置。

本机现有源码验证：PCI 翻译单元提取 1,981 个记录类型，`pci_driver` 288 B、`device_driver` 152 B、`bus_type` 168 B；e1000e 翻译单元提取 2,751 个类型，`e1000_adapter` 104 个字段、`net_device` 177 个字段。此配置为 x86_64，已有 `CONFIG_DEBUG_INFO_NONE=y`，这些值来自 Clang，尚未与该树的 DWARF/BTF 对照。

## 环境与启动

从源码开发需要 Node.js ≥ 20.19、VS Code ≥ 1.106、Python ≥ 3.9、Clang 驱动。当前解析器使用固定的 `libclang==18.1.1` Python 包（包含共享库），建议配合 Clang 18。VSIX 使用者不需要 Node.js 或项目虚拟环境。

Ubuntu / WSL 中安装项目依赖：

```bash
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r parser/requirements.txt
clang --version
```

如果没有 Clang，先通过操作系统的包管理器安装。macOS 使用下文的工具安装步骤；Windows 用户可在 WSL 中使用 Linux 包。

在 VS Code 中打开本项目，按 **F5**，选择 `Run Kernel Struct Graph`。构建完成后，在新开的 Extension Development Host 窗口中：

1. 打开 `examples/driver_model.c`。
2. 将光标放到 `struct pci_driver` 定义中，或选中 `pci_driver`。
3. 在编辑器内右键选择 **View Struct Map**，右侧辅助侧边栏展示结构体。也可在命令面板运行同名命令。
4. 变量或成员会直接定位到其类型；空白位置或 **Analyze Current C File** 可从列表选择起始结构体。
5. 点击 `driver` 字段的 **▸**，再展开内部 `bus` 的指针关联，得到父节点内嵌成员与外部目标的真实解析视图。
6. 切换 `device_driver` 的 **Memory Layout**，查看实际 Offset、Size 和 Padding；顶部标记应为 **Clang 真实解析**。

样例是独立编写的精简 C 声明，**不是 Linux 内核头文件**。它还包含位域、联合体、柔性数组和 packed 结构体，可用顶部的“Root structure”下拉框切换查看。

分析时读取编辑器当前缓冲区，也会传入打开且未保存的 `.c` / `.h` 缓冲区。修改源码或头文件后，再次运行分析命令即可更新图形。

开发配置会在调试窗口中临时禁用 `drcika.apc-extension`，避免 APC 美化扩展的激活错误。修改启动配置后需要停止调试、关闭旧开发窗口并重新按 F5，单纯重载旧窗口不会应用新参数。

## 验证编译数据库与头文件分析

项目自带可移植的小型工程 `examples/compile_database`，无需构建即可分析：

1. 在开发窗口打开 `examples/compile_database/include/device_model.h`，选中 `model_driver`。
2. 运行 **Analyze Current C File**，选择 `driver64.o` 或 `driver32.o` 编译记录。
3. 解析器使用该记录对应的 `driver.c`，并从实际包含的头文件中提取类型。64 位配置的 `model_driver` 为 **40 B**，32 位配置为 **24 B**。
4. 展开 `bus` 字段，验证跨头文件类型关系；切换 Memory Layout 查看偏移。
5. 展开画布上方“编译上下文”，检查工作目录、翻译单元、CONFIG 头文件指纹、生效参数与移除的参数。

示例中的 `autoconf.h` 是自编写的演示配置，不是 Linux 构建生成的配置。

自动发现从源文件目录向上查找 `compile_commands.json` 和 `build/compile_commands.json`，到工作区根目录停止。构建目录在源码树外时请显式配置 `kernelStructGraph.compilationDatabasePath`。配置可以是 JSON 文件路径或其目录，支持 `${workspaceFolder}`。

同一 C 文件有多条构建记录时首次选择具体配置。头文件通常没有独立编译记录，插件会要求选择一个**确实包含该头文件**的 C 翻译单元，并解析该 C 文件的完整包含上下文。右键命令会复用仍在候选列表中的最近编译记录，数据库变化后重新选择；**Analyze Current C File** 可手动换配置。未包含目标头文件或该 CONFIG 下没有定义时会报错，不自动借用相近文件名的参数。

有 Kbuild `.cmd` 文件时，会先根据 `deps_...` 包含记录缩小列表，并将最近使用的翻译单元放在前面。依赖记录尚未更新时，可选择“显示全部 C 编译记录”；最终解析仍会验证包含关系。普通 CMake 工程没有 Kbuild 记录时直接提供完整 C 编译列表。

如果发现数据库但其中没有当前 C 文件的记录，会提示更新数据库；不会退回默认参数。没有找到数据库时，独立 C 文件仍使用手动参数模式。

## Linux 内核使用

先使用目标架构和配置构建相关对象，生成头文件与 `.cmd` 编译记录，再在**完整内核源码树**运行其自带脚本。例如使用独立构建目录：

```bash
python3 scripts/clang-tools/gen_compile_commands.py \
  -d /absolute/kernel-build \
  -o /absolute/kernel-build/compile_commands.json
```

在 VS Code 设置中指定生成的数据库，然后打开 `include/linux/pci.h`，选择包含它的驱动 C 文件和相应构建配置进行分析。无需由插件运行内核构建。仅安装发行版头文件包时不一定包含数据库生成脚本。

支持 `arguments` 数组和 POSIX 引号格式的 `command` 字符串，优先使用 `arguments`；仅分词，**不执行数据库中的 shell 命令或编译器**。支持 `ccache` / `sccache` / `distcc` 前缀与 `@response-file`。带有环境赋值、shell 展开或复合命令的记录会明确报错。

参数适配保留 `-I`、`-D`、`-include`、`-m32`、target、packed / enum 等布局相关选项，移除对象输出和依赖文件生成选项。对部分 GCC 专用代码生成选项做显式兼容处理，全部列入上下文面板；其他不支持的选项由 Clang 报告。可从交叉 GCC/Clang 可执行文件名识别目标三元组，显式 target 参数优先。

从实际包含的 `include/generated/autoconf.h` 记录 CONFIG 来源与 SHA256。工作目录、数据库内容、响应文件展开结果、源文件缓冲区与头文件变化均参与缓存更新。GCC 插件（例如 RANDSTRUCT）不能直接由 libclang 重现，遇到此类参数会拒绝生成布局。Clang/GCC 的其他语义差异仍可能导致部分内核配置不可解析。

## 命令与配置

| 命令 | 用途 |
| --- | --- |
| `Kernel Struct Graph: View Struct Map` | 从编辑器光标 / 选区确定结构体，在右侧辅助侧边栏显示；C/H 编辑器右键菜单入口 |
| `Kernel Struct Graph: Analyze Current C File` | 解析活动 `.c` / `.h` 文件，并选择起始类型 |
| `Kernel Struct Graph: Open Struct Graph` | 打开或定位右侧 Struct Map；尚无图形时显示使用说明 |
| `Kernel Struct Graph: Open Demo Graph` | 切回原有模拟数据演示 |
| `Kernel Struct Graph: Back in Struct Map` | 恢复上一条阅读记录 |
| `Kernel Struct Graph: Forward in Struct Map` | 恢复下一条阅读记录 |
| `Kernel Struct Graph: Check Parser Environment` | 检查实际扩展宿主、Python 架构、原生库、Clang、SDK 和最小解析探针 |
| `Kernel Struct Graph: Build Workspace Struct Index` | 按当前编译数据库增量构建类型 / 反向引用 / 函数定义索引，可选读取函数体分析关系 |
| `Kernel Struct Graph: Validate Kernel Backend` | 批量验证代表性或全部 C 编译记录，生成诊断、类型覆盖和性能报告，并做独立编译器布局校验 |
| `Kernel Struct Graph: Find Indexed Struct` | 查询已索引类型，保留目标架构、CONFIG 和来源编译上下文 |
| `Kernel Struct Graph: Find Struct Owners` | 查询哪些结构体字段引用、包含目标类型 |
| `Kernel Struct Graph: Analyze Kernel Relations in Current File` | 分析当前 C/H 对应翻译单元的宿主、回调、成员访问和参数传递证据 |
| `Kernel Struct Graph: Query Kernel Relations` | 按结构体和成员查询已索引的关系与源码位置 |
| `Kernel Struct Graph: Trace Member Flow` | 查询成员沿直接参数转发的候选跨函数 / 跨文件路径 |
| `Kernel Struct Graph: Verify Layout with DWARF or BTF` | 选择同一配置的 vmlinux / 模块 / 对象文件，用 pahole 对照当前起始类型 |
| `Kernel Struct Graph: Export Struct Map Image` | 保存当前展开图为 PNG / SVG；也可点击工具栏“Export Image” |

真实解析需要可信工作区；Restricted Mode 中仍可使用模拟演示。插件解析声明，并按需读取函数体来确定源码位置的类型，不编译、链接或运行用户的 C 程序。

设置示例：

```json
{
  "kernelStructGraph.pythonPath": "${workspaceFolder}/.venv/bin/python",
  "kernelStructGraph.clangPath": "clang",
  "kernelStructGraph.compilationDatabasePath": "${workspaceFolder}/build/compile_commands.json",
  "kernelStructGraph.clangArgs": [
    "-Iinclude",
    "-DCONFIG_EXAMPLE=1",
    "--target=x86_64-unknown-linux-gnu"
  ]
}
```

- `pythonPath`：留空时依次查找工作区和扩展目录的 `.venv`，然后使用系统 `python3`（Windows 使用 `python`）。安装包自带 libclang 依赖，通常无需配置虚拟环境路径。
- `clangPath`：Clang 驱动的名称或路径。解析器通过它查询 builtin headers 目录，避免 `stddef.h` 等标准头文件缺失。
- `compilationDatabasePath`：留空时自动发现；可指定外部构建目录或 JSON 文件。不使用数据库的独立样例请留空。
- `clangArgs`：逐项填写参数，不是 shell 命令字符串；追加到所选编译记录后，可覆盖标准和目标架构。相对路径以编译记录的 `directory` 为基准；手动模式以工作区目录或源文件目录为基准。
- `libclangPath`：可选的共享库文件路径。默认使用 Python 包自带的 libclang 18；指定其他版本时需与 Python 绑定匹配。

顶部显示 Clang 实际返回的 target triple 和指针宽度，输出频道 `Kernel Struct Graph` 显示版本与生效的编译参数。设置 `--target=i386-unknown-linux-gnu` 后重新分析样例，可以比较 32 位布局；这不要求运行对应架构的程序。

如果出现错误，插件会提示并提供“查看输出”入口。常见原因：

| 提示 | 处理方式 |
| --- | --- |
| 找不到 Python / 缺少 libclang | 检查 `pythonPath`，用该解释器安装 `parser/requirements.txt` |
| 找不到 Clang 驱动 | 安装 Clang 或设置 `clangPath` |
| 找不到头文件 / 未知类型 | 检查选中的数据库、构建配置与生成头文件；手动模式补充 `-I`、`-D` |
| 所选翻译单元未包含头文件 | 选择真实包含该头文件且启用所需 CONFIG 的 C 文件 |
| 数据库没有当前 C 文件 | 构建对应对象并重新生成数据库，或检查 `compilationDatabasePath` |
| 当前文件没有完整定义 | 打开含有结构体定义的文件或头文件进行分析 |
| 解析超时 / 类型过多 | 当前每个翻译单元限制 10000 个记录类型、30 秒解析时间及 32 MiB 输出，选择包含范围更小的驱动 |

有 Clang error/fatal 诊断时不生成图形；warning 会显示在图中的诊断列表。前置声明对应的大小与布局显示“未知”，不会根据源码猜测。

类型目录通过跳过函数体的快速解析提取文件与头文件中的声明。光标处的类型无法在快速解析中确定时，再读取同一翻译单元的函数体，按需加入选中的局部结构体；两步均使用相同编译参数和未保存缓冲区。函数体解析出现 Clang error/fatal 时会报告诊断。C 文件仅使用头文件类型而没有自身结构体定义时，仍可选择所包含的类型。

## 后端索引、关系分析与验证

在内核工作区中运行 **Build Workspace Struct Index**，先选“代表性编译单元”，再选“类型与内核关系”。插件会按现有数据库处理 PCI、e1000e、进程、内存、文件、网络和工作队列；没有构建记录的样例列入 missingScenarios。一般 C 项目没有这些路径时使用前 8 个 C 编译记录。选择“全部 C 编译记录”可扩大到整个数据库，进度通知可取消，后续运行会增量继续。

索引保存在 VS Code 工作区存储中的 `kernel-index.sqlite`，重启后保留。结构体内容压缩去重，编译上下文独立记录；相同 USR 在不同 ABI、CONFIG 下的布局不会覆盖。源码、头文件、配置、响应参数、编译数据库、解析器版本和工具变化会影响失效或上下文选择；查询排除已失效结果，需重新构建后恢复。新增头文件会保守地使索引失效。完成全量构建后删除已不在数据库中的上下文。未保存缓冲区只返回当前分析快照，不写入磁盘索引。

Clang 使用 JSONL 常驻 Python 服务，扩展窗口内复用 Index、翻译单元和声明目录；最多保留 3 个翻译单元，空闲 120 秒退出。取消或异常后下次分析会重启服务。内存缓存只保存当前解析状态，磁盘索引负责跨重启复用。索引查询返回 coverage，结果只代表已构建且仍有效的编译单元。

关系命令输出 JSON 报告，保留源码文件、行列、函数、表达式及 confidence：

- `container_of`、`container_of_const`、`list_entry`、常见 list/hlist 取元素宏：先验证类型和成员路径，再记录宿主关系；循环宏中根据变量类型得到的关系标为 candidate。
- 回调：记录指定 / 位置初始化和字段赋值中的函数绑定，附带函数定义 USR 和位置。条件表达式中的多个候选不会提升为唯一目标；间接调用仍是候选关系。
- 成员访问：区分 read、write、read-write、address 和 type-only。写入指针指向的对象不会误报为修改指针字段本身。
- 参数传递：支持从成员参数进入直接函数调用，并沿直接参数转发跨文件查询到解引用读写，最多 8 层；按编译选项、架构和 CONFIG 限制组合。所有合成路径标为 candidate，不证明该运行路径一定执行。通用别名、任意宏内部访问和未索引头文件内联函数不在完整覆盖范围内。

**Validate Kernel Backend** 在工作区存储中保存 `validation-report.json`：每个翻译单元含预期类型、诊断、耗时、服务复用统计和关系计数；独立布局检查编译自带的小型样例，通过对象符号对照 GCC / Clang 在 32/64 位上的 62 个大小、对齐和偏移值，不执行对象文件。缺少工具或目标支持会报告 unavailable。

**Verify Layout with DWARF or BTF** 使用 pahole 读取用户选择的已有产物，比较当前类型的大小及可明确解码的非位域成员偏移和大小。位域、重名 / 嵌套歧义和对齐值会保留为未验证；没有调试信息时返回 unavailable，不当作通过。必须选择与当前源码及 CONFIG 对应的产物，当前命令不自动证明配置相同，也不把二进制导入为完整类型目录。

本机 `/path/to/linux` 的代表性回归包含 7 个已构建的编译单元，类型与关系分析均通过，`lib/list_debug.c` 无构建记录并明确列为缺失。详细诊断、性能、关系计数和布局检查见 `artifacts/backend-validation.json`。这不是对全部 2,909 个编译记录或其他架构配置的验收。

## 导出与复制图片

v0.9.1 增加 **Copy Image**：在 Struct Map 工具栏点击后，当前展开图会以 PNG 写入系统剪贴板，成功后提示“Image copied”，可直接粘贴到支持图片的聊天、文档或绘图工具。复制保留与导出相同的筛选、分页、节点位置和折叠状态，包含视口外节点。

复制由显示图形的客户端 Webview 完成，WSL / SSH 端无需安装额外剪贴板工具。剪贴板不可用或访问被拒绝时会显示失败原因，可重试或保存图片。使用 PNG 图片类型，不复制文件路径或图片的文本编码。

在 Struct Map 工具栏点击 **Export Image**，选择 PNG 或 SVG，再选择保存位置。输出整个当前展开图，包含视口外的节点和连线；保留当前字段 / 布局视图、分页、筛选、节点位置与折叠状态。文件标明架构、CONFIG 指纹、数据来源及可见行数，模拟数据明确标记。未展开的类型和其他页字段不会自动加入图片。

PNG 以最高 2 倍分辨率输出，限制最大边长 8192 像素、总像素约 1600 万；图形过大时提示改用 SVG。SVG 使用独立矢量元素，不依赖 VS Code 主题、网页或外部资源；悬停字段可查看完整类型，PNG 中较长文本显示省略号。可先“Auto Layout”再导出。

## 图形交互

- 嵌入成员使用 **▸ / ▾** 在父节点内部展开、收起；指针成员使用 **→ / −** 显示或隐藏外部类型连线。
- **Expand embedded** 只展开当前筛选匹配的本层嵌入成员；**Expand pointers** 展开匹配的指针关联；**Collapse branches** 收起本层分支。
- 同类型的不同嵌入成员按成员路径分别保存状态；外部指针目标按类型复用，支持共享引用、循环引用和自身指针。
- 收起嵌入成员、筛选掉父字段或翻页隐藏父字段时，子块及内部箭头一起隐藏，但保留后续恢复所需的展开、视图和分页状态。其他可见连线仍引用的目标继续保留。
- 标题按钮可折叠字段详情；该类型直接发出的指针连线保留并连接到摘要点。嵌入块的整体开关位于父字段行，两种操作使用不同标签。
- **Fields / Memory Layout** 切换字段与内存视图。各嵌入块的 **Filter members** 可打开独立筛选控件；文字搜索和类型筛选组合生效，修改筛选回到第一页。
- 每层独立分页，每页最多 10 行；子成员不占用父层的分页名额。当前类型中被筛选或翻页隐藏的直接指针字段，其连线连接到该类型摘要。
- 内存视图区分 **LOCAL** 局部偏移和 **ROOT** 相对外层类型的累计偏移，保留 bit 精度；展开不会重复计算父级大小或 Padding。
- 联合体按真实重叠偏移显示。结构体数组只展开一份元素类型模板；柔性数组不假设实际数量，模板的外层存储偏移保持未知。指针数组仍画指针箭头。
- 点击字段名称跳转到原始字段声明；嵌入块或类型标题旁 **↗** 跳转到类型定义。
- 箭头表示指针类型关系，不推断运行时指针值、具体对象或回调目标。
- 拖动外部节点标题移动卡片；展开使卡片变高时，保留该卡片位置并向下避让发生重叠的邻居。**Auto Layout** 可按实际尺寸重新排布。
- **Focus type…** 同时提供外部类型和可见嵌入路径，可定位到嵌入块。阅读历史保存各路径状态、节点位置和视野；导出与复制保留相同的可见树和指针连线。
- 旧版按类型共享的图形状态会迁移到独立成员路径。隐藏侧边栏仍保留状态，重载 VS Code 后重新分析。

尚未实现逐字节内存网格。

## 构建、测试与安装包

```bash
npm run build
npm test
npm run test:parser
npx playwright install chromium
npm run test:e2e
npm run package
```

- `npm test`：图模型、Padding、缓存和真实 Python 子进程桥接测试；需要先安装解析器环境。
- `npm run test:backend -- /path/to/linux`：通过生产桥接做代表性类型 / 关系构建及复用回归，写入 `artifacts/backend-validation.json` 与本地测试索引；不运行内核 make，不修改内核源码。包含固定布局样例的编译检查。
- `npm run test:parser`：libclang 集成测试，包含与 Clang 编译出的程序对照 `sizeof` / `_Alignof` / `offsetof`。可用 `KSG_PYTHON` 和 `KSG_CLANG` 环境变量指定测试工具。
- 浏览器测试覆盖菜单与辅助侧边栏声明、历史分支、图形与相机恢复、32/64 位上下文切换、视图复用、光标快照、变量 / 成员 / 选区 / 同名变量定位、系统 Python 加载打包的 libclang、420 px 窄侧栏、CSP、真实解析数据、源码导航及演示交互；图片测试验证 PNG / SVG 保存、真实 PNG 剪贴板写入与粘贴、用户点击激活状态、权限拒绝和接口不可用的反馈。测试替代了桌面 VS Code API，真实 VS Code 窗口仍需手工验收。
- 打包结果为 `artifacts/kernel-struct-graph-0.10.0-<target>.vsix`。在 VS Code 中运行 `Extensions: Install from VSIX...` 安装。构建会从开发环境复制固定版本的 libclang 到 `dist/parser`，并包含其 Apache 2.0 with LLVM Exceptions 许可证。

对已构建的源码树做读取与交互验证：

```bash
npm run test:kernel-source -- /path/to/linux
KSG_KERNEL_SOURCE=/path/to/linux npm run test:e2e
```

`test:kernel-source` 只读取现有数据库、配置、源码与 Kbuild 依赖记录，不运行 make；报告在 `artifacts/kernel-source-verification.json`。设置 `KSG_KERNEL_SOURCE` 后，浏览器测试额外验证真实 PCI 链路、PCI 函数中的变量与成员类型定位、e1000e 大型结构体，未设置时跳过这三项。

可选的真实 Linux 头文件验证，需要已配置的内核构建目录、make、对应编译器和 pahole：

```bash
npm run test:kernel -- /usr/src/linux-headers-6.8.0-151-generic
```

该开发测试在临时目录编译自带的最小 PCI 探针，从实际 Kbuild 记录构造数据库，经生产解析桥接读取类型，再与 pahole 从对象文件中读出的 DWARF 大小与每个字段的偏移、大小逐项比较。报告保存在 `artifacts/kernel-layout-verification.json`。插件的 Verify Layout with DWARF or BTF 命令可按当前起始类型检查其他构建产物；它提供校验报告，尚不从二进制建立完整图形数据集。

本机 Linux 6.8.0-151 x86_64 配置的验证结果：`pci_driver` 280 B / 16 个字段、`device_driver` 144 B / 19 个字段、`bus_type` 168 B / 22 个字段，57 个成员全部匹配。该结果仅代表报告中记录的配置，不适用于所有内核版本或 CONFIG。

每个平台 VSIX 包含 Python 解析脚本、libclang 18.1.1 的 Python 绑定及对应平台 / 架构的共享库、依赖清单和 C 样例，**不包含 Python 运行时或 Clang 驱动**。安装后可使用系统 Python，仍需系统提供 Clang builtin headers。`local-dev` 为本地 publisher 占位值；正式发布前需要自己的 publisher、仓库地址和开源许可证。

修改插件或前端后重新构建，并在开发窗口执行 `Developer: Reload Window`。也可分别运行 `npm run watch:extension` 与 `npm run watch:webview`。

## 独立前端调试

```bash
npm run dev
```

浏览器预览使用模拟数据，不提供本地文件解析能力。插件加载本地生产资源，通过 `postMessage` 与扩展端通信，不依赖开发服务器或 CDN。

## 工程结构

```text
src/
  extension.ts             命令与生命周期
  GraphSidebar.ts          辅助侧边栏 Webview、CSP、数据与源码导航消息
  CFileAnalyzer.ts         编辑器缓冲区、配置、取消、起始类型选择
  CompilationDatabase.ts  数据库发现、记录选择、参数分词与兼容处理
  HeaderContexts.ts        根据 Kbuild 依赖筛选头文件上下文
  ClangParser.ts           Python 子进程、缓存与头文件失效检查
  RuntimeResolver.ts       Linux / macOS 工具定位与配置路径展开
  WorkspaceIndex.ts        编译数据库批处理、持久索引和查询桥接
  BackendCommands.ts       后端命令、取消进度与报告
  StructService.ts         模拟数据提供者
parser/
  clang_parser.py          libclang AST、真实布局、USR、诊断
  service.py               JSONL 常驻服务与请求调度
  runtime_support.py       Python / 原生库架构检查、macOS SDK 发现
  analysis_session.py      翻译单元 LRU 与依赖失效
  index_store.py           SQLite 类型、反向引用、函数和关系索引
  kernel_analysis.py       宿主、回调、访问及有界参数流转
  layout_reference.py      GCC 对象符号与 DWARF/BTF 布局对照
  requirements.txt         固定版本的 Python 依赖
shared/
  types.ts                 类型、源码位置、诊断与消息协议
  layout.ts                位级布局与 Padding
  mockData.ts              模拟演示
webview/src/
  App.tsx                  关系图、类型选择与诊断
  exportGraph.ts           独立 SVG 与 PNG 渲染
  clipboard.ts             客户端 PNG 图片剪贴板写入
  graph/                   可达性、状态恢复与布局
  nodes/                   结构体节点
  components/              字段与内存布局
examples/driver_model.c     自包含的真实解析样例
examples/compile_database/  双目标配置、跨文件与 CONFIG 示例
tests/                     单元、解析器、子进程与浏览器测试
```

缓存包含源文件、未保存缓冲区和编译参数；磁盘头文件通过纳秒级修改时间与大小校验。结构体使用 Clang USR 标识，数据集 ID 包含编译上下文，以避免不同架构或内容共用图形状态。

## 分析边界

此版本提供可重复的静态源码分析与布局校验，尚不具备路径敏感的全程序分析、通用指针别名分析或任意宏包装函数建模。未发现关系不等于源码中不存在关系；查询报告的 coverage、truncated 和 analysisSummary 标明实际覆盖范围。

技术参考：[编译数据库格式](https://clang.llvm.org/docs/JSONCompilationDatabase.html)、[内核数据库生成脚本](https://github.com/torvalds/linux/blob/master/scripts/clang-tools/gen_compile_commands.py)、[libclang 类型与布局 API](https://clang.llvm.org/doxygen/group__CINDEX__TYPES.html)、[VS Code Webview](https://code.visualstudio.com/api/extension-guides/webview)。

浏览器回归和预览图生成可通过 `KSG_BROWSER_PATH` 指定已安装的 Chrome 可执行文件，默认使用 Playwright 浏览器。独立扩展宿主检查可通过 `KSG_VSCODE_EXECUTABLE` 指定 VS Code 启动文件，默认下载项目固定的测试版本。
