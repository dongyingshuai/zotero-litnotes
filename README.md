# 文献备注表（Zotero 插件）

像 Excel 一样给每篇文献写备注，用文件夹整理，一眼想起这篇文章讲了什么。

![界面：左边是文件夹，右边是文献表](docs/screenshot.png)

*图中的文献和备注是示例。*

## 下载

| 系统 | 安装文件 | 说明 |
| --- | --- | --- |
| macOS | [litnotes-macOS.xpi](macOS/litnotes-macOS.xpi) | [macOS 安装说明](macOS/README.md) |
| Windows | [litnotes-Windows.xpi](Windows/litnotes-Windows.xpi) | [Windows 安装说明](Windows/README.md) |

需要 Zotero 7 到 11。两个安装文件内容相同，分开放只是方便下载；插件会自己识别系统，显示对应的按键。装好以后，Zotero 会自动检查更新。

## 功能

- **写备注**：点备注格直接写，自动保存。Enter 写下一篇，Shift+Enter 换行，Esc 取消。
- **看备注**：表里显示备注全文；Zotero 的文献列表多一列「备注」，右侧栏多一个备注框。
- **文件夹**：新建、子文件夹、重命名、删除，把文献拖进去归类。它们就是 Zotero 左侧的文件夹，两边同步。
- **查找**：搜标题、备注、作者、期刊；点表头排序；只看还没写备注的文献。
- **打开**：点标题在文库中定位，点旁边的小图标打开全文。
- 跟随系统的深色模式。

## 备注存在哪里

每条备注是文献下面的一条普通 Zotero 笔记，带「文献备注」标签。所以它会随 Zotero 同步，卸载插件也不会丢。

删除文件夹不会删除里面的文献和备注，文件夹可以从 Zotero 回收站恢复。

## 测试情况

在 Linux 版 Zotero 7.0.32、10.0.11、11.0 上用鼠标和键盘实际操作测试过。macOS 和 Windows 还没有做过完整的实机测试，遇到问题请开 issue，写明系统和 Zotero 版本。

## 自己打包

```
python3 build.py
```

源码在 `src/`，只需要 Python 3，没有其他依赖。

| 文件 | 作用 |
| --- | --- |
| `src/bootstrap.js` | 插件的启动和关闭 |
| `src/content/store.js` | 备注和文件夹的读写 |
| `src/content/ui.js` | 加到 Zotero 主窗口的按钮、备注列和侧栏 |
| `src/content/table.*` | 文献备注表页面 |

版本变化见 [CHANGELOG.md](CHANGELOG.md)。
