# 裁剪透明边/白边（Serpent 插件）

简体中文 | [English](./README.en.md)

自动检测并去除图片上下左右的多余透明边框或白边，预览对比后原地覆盖原资产，保留资产 ID、标签和文件夹位置。

## 功能

- **两种入口**：选中 PNG/JPEG/WebP/AVIF/TIFF/GIF 图片右键 →「裁剪边缘：选中图片」；工作区菜单 →「裁剪边缘：扫描整个库」（后台 Job，可取消）。
- **自动回退与可切换检测模式**：默认「仅透明边」，若整批未扫到任何透明边，自动改用「仅白边」重扫；也可固定为「仅白边」或「透明边 + 白边」。逐行逐列扫描四边连续空白区域，自内向外确定内容边界；支持透明阈值、白边容差与保留边距。
- **可视化预览**：iframe 弹窗并排显示每张图的原图与裁剪结果缩略图、尺寸变化与裁掉面积比例，每张图可单独勾选或取消勾选（支持全选/反选），仅勾选的图片会被原地覆盖，页面背景为纯白 #fff。鼠标悬浮到任一张缩略图上，光标处浮出双图放大镜，按裁剪框映射同步显示两张图同一位置的细节，跟随指针移动取景，滚轮可调 1.5×–8× 倍率；弹窗内可改模式与参数后一键重新计算。
- **原地覆盖**：通过 `assets.replaceContent` 写回，PNG/WebP/GIF 等输出 PNG（保留透明通道），JPEG 输出 JPEG（避免扩展名与编码不一致），带上 `expectedRevisionId` 避免并发覆盖；确认前不会改动任何图片。
- **主动跳过**：无多余边缘、全空白、动图（可选）、链接资产（可选）、超过体积上限或解码失败的图片都会跳过并计数。

## 运行模式与权限

本插件使用 `unrestricted` 模式，运行在本地 Node.js 子进程中，并调用 Serpent 自带的 FFmpeg / ffprobe 解码与重编码图片。非受限模式拥有完整 Node 能力，权限清单是 Serpent API 的能力门槛与风险披露，**不是**对 Node 代码的沙箱限制。插件不发起网络请求、不写入插件私有数据目录，也不捆绑原生模块、第三方二进制或 npm 依赖。

声明权限：`library.read`、`asset.read`、`content.read`、`content.write`、`media.binaries`、`storage.read`、`ui.dialogs`、`ui.notify`、`job.manage`。

`content.write` 允许覆盖原资产内容，且插件不含回收站或撤销操作；请务必先检查预览再提交。

## 支持平台

`any` — 纯 JavaScript，无捆绑原生二进制；兼容 `darwin-arm64`、`darwin-x64`、`win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`，使用 Serpent 自带的 FFmpeg / ffprobe。

## 安装

可在「设置 → 插件 → 插件社区」直接安装，或在「高级安装」中粘贴 `https://github.com/SodaCodeSave/Serpent-Plugin-TrimBorders`，也可从[最新 Release](https://github.com/SodaCodeSave/Serpent-Plugin-TrimBorders/releases/latest) 下载 `com.serpent.trim-transparent-1.0.0-any.zip` 后选择「本地 ZIP」。安装后需在插件设置中信任并启用。

Release ZIP 内为平铺的相对 POSIX 路径，附带 `SHA256SUMS`；无需执行 `npm install` 或构建步骤。

## 设置

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `border-mode` | `transparent` | 边缘检测模式：`transparent` 仅透明边（未发现时自动回退白边）、`white` 仅白边、`both` 两者 |
| `alpha-threshold` | 0 | Alpha ≤ 该值视为透明；调大可裁掉接近透明的边缘 |
| `white-threshold` | 16 | RGB 三通道均 ≥ 255 - 容差 视为白底；0 表示仅纯白 |
| `padding` | 0 | 裁剪框四周额外保留的像素数 |
| `max-image-bytes` | 20 | 单张最大体积（MB），超过则跳过 |
| `workers` | 3 | 并发解码进程数 |
| `include-linked` | false | 是否包含链接资产 |
| `skip-animated` | true | 是否跳过 GIF 与动态 WebP |

全库扫描时可在开始弹窗中临时调整模式、阈值、边距、链接资产与动图选项；预览弹窗内也可随时改参数重新计算。

## 许可

MIT
