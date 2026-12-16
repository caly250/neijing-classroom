# 内经一起课堂（NeijingClassroom）

《黄帝内经》一级条文电子遮黑默背与跨端同步学习工具，支持 Windows 桌面端（C# + WebView2）、Android 移动端与纯静态单页模式，配合坚果云 WebDAV 实现学习进度与笔记双向同步。

## 主要特性

- **电子遮黑默背**：
  - 默认「遮半句」模式，避免只遮零星小词导致提示过多；
  - 「首字模式」自动跳过「黄帝曰」「岐伯曰」等对话套话；
  - 点击或空格揭字后支持限时自动回遮，减少纸质书翻页与反复遮挡的不便。
- **跨平台共用前端**：桌面端与 Android 端共用 `www/` 静态前端，支持原生 HTTP/JS 桥接。
- **WebDAV 双向云同步**：支持坚果云等标准 WebDAV 服务，自动同步默背进度、掌握状态与个人笔记。
- **复习与筛选**：支持按篇目筛选、只看未掌握、卡壳池、间隔复习与本地搜索。

## 目录结构

- `src/Program.cs`：Windows WebView2 桌面壳与原生 WebDAV 桥接
- `android/`：Android 原生 WebView 壳与 TTS / WebDAV 桥接
- `www/`：跨平台前端页面、样式、逻辑与一级条文数据
- `data/chapters.json`：篇目索引数据
- `build.ps1`：Windows 桌面端与单文件 HTML 构建脚本
- `build-apk.ps1`：Android APK 构建脚本

## 快速开始

### 1. 直接浏览器运行
用任意本地静态服务器打开 `www/index.html` 即可直接使用（纯浏览器模式下进度保存在 `localStorage`）。

### 2. 构建 Windows 桌面端
需准备 `.NET Framework 4` 编译器（`csc.exe`）与 WebView2 运行库（`Microsoft.Web.WebView2.Core.dll`、`Microsoft.Web.WebView2.WinForms.dll`、`WebView2Loader.dll`）：

```powershell
$env:WEBVIEW2_DIR = "你的WebView2DLL目录"
# 可选：若使用 Visual Studio Roslyn 编译器，可指定 $env:CSC_PATH
.\build.ps1
```

### 3. 构建 Android APK
需准备 JDK 17+（`JAVA_HOME`）与 Android SDK（`ANDROID_SDK_ROOT`）：

```powershell
$env:JAVA_HOME = "你的JDK目录"
$env:ANDROID_SDK_ROOT = "你的AndroidSDK目录"
.\build-apk.ps1
```

## WebDAV 同步配置

开源版本已清空默认账号与密码。如需开启云同步：
1. 在坚果云「账户信息 → 安全选项 → 第三方应用管理」中生成独立应用密码；
2. 打开软件右上角「同步设置」，填入你的 WebDAV 地址（默认 `https://dav.jianguoyun.com/dav/NeijingClassroom/progress.json`）、邮箱账号与应用密码即可。

## 开源协议

本项目基于 [GNU AGPL-3.0](LICENSE) 开源。
