# Kernel Struct Graph

[English](README.md) | [简体中文](README.zh-CN.md)

用交互图查看 Linux 内核、驱动和其他 C 项目里的结构体。右击结构体类型名、变量或成员表达式，选择 **View Struct Map**，即可在 VS Code 的右侧辅助边栏打开关系图。

**MIT 许可证 · VS Code 1.106 及以上**

![PCI 驱动结构体关系图](media/struct-map-preview.png)

上图展示 Linux 内核 PCI 驱动模型。结构体大小和偏移取决于所选目标架构、生成的头文件和内核配置。

## 功能

- 在父结构体内部展开嵌入成员，以箭头查看指针目标类型；共享指针目标和循环引用复用类型节点。
- 按字段名称和类别筛选：结构体、指针、回调、值、数组、位域和联合体。
- 查看 Clang 提供的大小、对齐、位偏移和 Padding。
- 恢复最近的阅读会话，包括已展开节点、筛选条件和图形布局。
- 建立区分编译配置的持久化类型索引和反向引用索引。
- 跨已索引的翻译单元查找前向声明的定义，并比较冲突的结构体布局。
- 查看 `container_of`、链表宿主、回调绑定、成员访问以及跨索引文件有限参数转发的源码证据。
- 将当前展开图导出为 PNG 或 SVG，或直接**复制 PNG 图片到剪贴板**，粘贴到文档或对话中。

插件界面、命令、内置诊断和导出图形的标签均使用英文。本文档也提供 [英文版](README.md)。

## 安装并打开第一张结构图

1. 从 [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=TATAROSE.kernel-struct-graph) 将插件安装到源码工作区所在的环境。
   如果使用下载的 VSIX，运行 **Extensions: Install from VSIX...**，选择与该环境操作系统和 CPU 匹配的安装包。
2. 安装 **Python 3.9 及以上版本**和 **Clang 驱动**。插件已内置 libclang 18.1.1 及其 Python 绑定。
   使用 VSIX 安装后，无需 Node.js、npm、项目虚拟环境或单独执行 pip 安装。
3. 运行 **Kernel Struct Graph: Check Parser Environment**，检查所选 Python、原生库、Clang 头文件和小型解析样例。
4. 打开 `.c` 或 `.h` 文件，将光标放在结构体类型、变量或成员表达式上，右击选择 **View Struct Map**。
5. 点击 **▸ / ▾** 在父级内部展开或收起嵌入成员；点击指针成员旁的 **→** 查看外部目标类型。
   通过 **Fields** 和 **Memory Layout** 切换字段与内存布局视图。
   点击 **Export Image** 保存图片，或点击 **Copy Image** 复制图片到剪贴板。

**Open Demo Graph** 可以在没有本地解析依赖时打开明确标注的简化演示图。解析本地源码需要信任工作区。

同类型的多个嵌入成员按成员路径分别保存视图、筛选和分页状态。嵌入块的 **Filter members**
可打开筛选控件。收起成员、筛选掉父字段或翻页隐藏父字段时，其子块及内部箭头一起隐藏，
再次展开会恢复状态；被其他可见连线引用的指针目标继续保留。**Expand embedded** 只展开一层，
**Expand pointers** 展开当前筛选匹配的指针关联，不自动递归追踪后续指针。

**Memory Layout** 中的嵌入成员区分局部偏移和相对外层类型的累计偏移。结构体数组只展开一份
元素类型模板；柔性数组不推测实际元素数量和存储。联合体保持重叠偏移，展开不改变父级大小或
Padding。阅读历史、SVG/PNG 导出和图片复制使用相同的可见成员树及指针关系。

## 查找类型定义并比较布局

为 C 项目准备 `compile_commands.json` 后，点击图工具栏中的 **Index**，也可以点击指针旁的
**Incomplete (Build Index to resolve)**。选择索引范围和分析深度，构建完成后点击指针箭头即可查看索引中的定义。
解析后的卡片可以跳转到定义源码。存在冲突时，可点击卡片中的 **Layout Variants** 切换布局或比较字段，
也可以在 **Index** 面板中点击 **List Conflicting Struct Definitions** 浏览冲突。

## 平台安装包

| 源码工作区 / 扩展宿主 | 安装包目标 |
| --- | --- |
| Linux 或 WSL，Intel / AMD 64 位 | `linux-x64` |
| Linux，ARM64 | `linux-arm64` |
| macOS，Intel | `darwin-x64` |
| macOS，Apple Silicon | `darwin-arm64` |

Linux 安装包面向 glibc 发行版。Windows 用户可以使用 **WSL**，或通过 **Remote SSH** 连接 Linux 工作区。
从 Mac 或 Windows 电脑连接 Linux 时，应将插件安装到 Linux 工作区。本版本不提供原生 Windows 或 Alpine/musl 安装包。

在 Ubuntu / Debian / WSL 中，使用系统包管理器安装 `python3` 和 `clang`。
在 macOS 中，安装 Python 3.9 及以上版本和 Xcode Command Line Tools。插件会自动查找 Homebrew Python 和 LLVM；
需要匹配的内置头文件时，可以选择 LLVM 18。Python 和内置原生库必须使用相同 CPU 架构，环境检查命令会说明架构不匹配的问题。

安装包架构对应扩展宿主，与 C 项目的目标架构独立：Linux x64 宿主可以分析 32 位 ARM 项目。
环境检查使用宿主默认目标进行探测，不会验证项目的编译数据库。

公开的平台安装包必须通过对应平台的原生 CI 和打包解析器检查。仅通过归档或原生库文件格式检查，不代表已在目标平台运行验证。

## 阅读 Linux 内核源码

使用已配置的内核源码树，准备生成的头文件和最新的 `compile_commands.json`。
构建相关对象文件后，可使用内核自带脚本生成编译数据库：

```bash
python3 scripts/clang-tools/gen_compile_commands.py -o compile_commands.json
```

查看头文件时，选择实际包含它的 C 翻译单元及构建配置。存在 Kbuild 依赖记录时，插件会据此缩小候选范围。
图中会显示所选翻译单元和 CONFIG 指纹。

编译数据库在工作区外时，设置 `kernelStructGraph.compilationDatabasePath`。
源码路径和头文件搜索路径必须在运行解析器的机器上有效；从另一台机器复制包含绝对路径的数据库，不会自动映射这些路径。

内核目标 ABI 由显式目标参数、交叉编译器名称或明确的 x86 / ARM64 Kbuild 上下文决定。
无法确定目标时，请在 `kernelStructGraph.clangArgs` 中设置合适的 `--target`。
插件不会在分析 Linux 内核时默默套用宿主 Mac 的 ABI。

编译数据库读取器和解析器使用统一的、经过确认的参数规则，移除 GCC 代码生成选项，
例如 `-mapcs`、`-mapcs-frame`、`-mno-apcs-frame`、`-mno-sched-prolog`、
`-fno-ipa-sra` 和 `-mno-thumb-interwork`，并在编译上下文的已移除参数中记录。
手动解析参数也适用这些规则。CPU、ABI、浮点、字节序、预处理和结构体布局选项继续保留，
其他未知选项不会被自动丢弃。

编译数据库可能由比内置 libclang 18 更新的 Clang 生成。插件会在所选目标和语言上下文中检测实际加载的库，
按需移除其不支持的 `-fexperimental-late-parse-attributes`（及否定形式）、
`-Wno-default-const-init-unsafe` 和 `-Wno-unterminated-string-initialization`，
并在编译上下文的已移除参数及诊断中记录。其他未知选项仍会报错。
`kernelStructGraph.clangPath` 用于查找内置头文件；更改此设置不会更换实际解析用的 libclang。
新增过滤规则需要确认其对分析结果的影响；检测出参数不受支持，并不代表可以安全移除。

## 分析与布局的边界

编译错误会中止分析，警告会保留并显示。不完整类型的大小保持未知。
布局对应报告中记录的架构和构建配置，不能推及所有内核版本或 CONFIG。

关系报告保留源码位置和置信标签。回调绑定描述静态赋值关系。
组合参数流路径属于**候选路径**，仅覆盖直接转发，深度最多八层。
分析范围不包括通用指针别名、任意宏内部逻辑或完整的路径敏感分析。查询结果为空，不代表不存在访问。

**Verify Layout with DWARF or BTF** 可选用 `pahole`，与配置匹配的已有构建产物比较布局。
独立对象符号校验需要合适的编译器、ELF 对象和支持 GNU 风格选项的 `nm`。
缺少工具、对象格式支持或调试信息时，会明确报告不可用，不会算作校验通过。这些可选检查不会阻止基本的结构体浏览。

图片导出和复制保留当前展开、筛选、分页及折叠状态，也包含视口外的节点。
其他分页和未打开的类型不会自动加入图片。

## 问题反馈与贡献

反馈问题时，请尽可能提供插件版本、扩展宿主操作系统 / CPU、环境检查结果、相关诊断和最小复现样例。
提交前移除私有源码和机器专属信息。

开发命令、设置和本地测试见 [开发指南](docs/DEVELOPMENT.zh-CN.md)，版本变化见 [更新日志](CHANGELOG.md)。

## 许可证

项目代码采用 [MIT 许可证](LICENSE)。内置依赖保留各自许可证，详见 [第三方声明](THIRD_PARTY_NOTICES.md)，
其中包括 libclang 的 Apache 2.0 with LLVM Exceptions 许可证。

## 查询 GCC 交叉工具链

在扩展宿主的 VS Code **用户 / 远程设置（JSON）**中，显式配置编译数据库使用的编译器：

```json
{
  "kernelStructGraph.queryDrivers": [
    "/opt/toolchain/bin/arm-none-linux-gnueabi-gcc"
  ]
}
```

该机器级设置只接受绝对路径，不支持通配符，默认为空，且需要信任工作区。
Remote SSH 场景使用远程机器上的路径。配置后，对项目 C/H 文件执行 **View Struct Map**
或 **Build Workspace Struct Index**。环境检查命令仍然只检查宿主解析器，不选择项目编译命令。

插件查询被允许的编译器，提取默认目标架构和系统头文件目录。查询保留 sysroot、CPU、ABI、
浮点、字节序和 multilib 选项；用户显式指定的目标架构优先。`-nostdinc` 继续生效。
查询出的系统路径替代 Clang 默认系统路径，隐式 GCC 内置头文件改用 Clang 资源头文件。
项目显式指定的头文件路径和宏保持不变；插件不会改写显式 GCC 内置头文件路径，也不会导入
全部 GCC 预定义宏。如果这些头文件依赖 GCC 内建函数，需要提供 Clang 兼容的解析上下文。

查询遇到 `-B`、specs 文件或 GCC-toolchain 覆盖选项会明确报错，避免查询错误的搜索配置或执行替换子工具。
查询不使用 shell，每次调用限制为 5 秒并限制输出大小。缓存最多保留 1 分钟，按编译器身份、
工作目录、查询参数和环境区分。被允许的编译器查询失败会中止分析；不在列表中的编译器不会
被执行，仍按已有的编译命令规则解析。**Kernel Struct Graph** 输出面板记录查询结果和待解析
参数，源码解析失败时也能查看；成功结果另包含 libclang 实际使用的参数。

这不能保证任意 GCC/Clang 行为完全等价。编译器扩展、隐式宏差异和 GCC 插件仍可能造成不兼容；
未知参数继续报错。可使用 **Verify Layout with DWARF or BTF** 和 `pahole` 对照同一配置的构建
产物；产物需保留类型信息，目前校验类型大小、能明确识别的成员偏移和大小，不校验对齐或
无法可靠读取的位域。

## 在报错时过滤不支持的编译参数

源码分析遇到未知编译参数时，可点击 **Filter and Retry**，将当前参数精确保存到源码所在
工作区文件夹的 `kernelStructGraph.removeArgs` 设置，并对原来的源码和光标位置重试。
关闭提示则保留该参数；若遇到另一个未知参数，需要再次选择。可在工作区设置中编辑或删除
这些规则，后续批量索引也会使用该配置。

过滤仅作用于解析，不修改编译数据库或实际构建命令。采用精确匹配，不支持通配符、单独
参数值或绕过编译器插件限制；支持 `--option=value` 形式。宏和头文件选项的值会保留。
带单独参数值的选项需要显式配置 Clang 解析上下文。用户移除的参数会记录在编译上下文中，
结果同时提示解析或布局可能偏离实际构建；过滤参数不代表二进制布局已校验。
