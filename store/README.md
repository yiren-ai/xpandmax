# XPand · Chrome Web Store 上架材料

- 商店安装包：运行 `npm run package:store`，输出 `dist/xpandmax-版本号-chrome-web-store.zip`，`manifest.json` 直接位于 ZIP 根目录。
- 图标：`extension/icons/`，包含 16、32、48、128 像素 PNG，由 `generate_assets.py` 生成（需要 Pillow，仅制作素材时用）。
- 截图与宣传图：运行 `npm run store:assets`（`render-listing.mjs`），输出
  - `screenshots/zh-CN/1-author.jpg` … `5-popup.jpg`、`screenshots/en/` 同名 5 张，均为 1280×800；
  - `promo/zh-CN-440x280.jpg`、`promo/en-440x280.jpg`。
  前 4 张用官网 `website/assets/shots/` 里的真实 X 截图加标注，账号均为公开账号（中文图如 @DashHuang、@LiEvancool、@Aryaccl，英文图如 @Youkhna、@henrik_gombos、@rossark0、@callmeyoung93）；第 5 张是用真实插件渲染的弹窗。脚本会检查图片加载和元素是否越界，任一失败退出码为 1。
- 商店文案、权限说明、审核步骤和隐私申报：`listing-zh-CN.txt`；英文条目和英文审核步骤：`listing-description-en.txt`。

图标与宣传图为原创几何图形（墨色底、开口圆环加一个黄点），不使用 X 或 Chrome 官方标志。

发布前确认隐私政策地址可公开访问、联系邮箱正确、注册/身份与付款步骤完成，并按后台实际字段完成隐私申报。准备好 ZIP 或创建草稿不代表已送审，送审不代表已通过或已上架。


## 1.0.6 更新提交（保留翻译后的引用作者信息，提示旧页恢复方法）

- 整页翻译给账号文字包裹多层 font 时，继续核对完整账号，恢复引用作者卡及缺少作者标记时的引用流速。
- 弹窗未收到当前页设置脚本的回应时，提供在新标签页打开 X 或保存草稿后刷新 X 的条件式指引。不会自动刷新，不读取标签页网址，不新增权限和网络请求。

## 1.0.5 更新提交（恢复作者行高度）

- 帖子头部按钮保留 30×30 像素点击区域，避免撑高作者行和挤偏原生图标。权限不变。

## 1.0.4 更新提交（恢复作者信息和帖子流速）

- 部分 X 页面缺少作者节点标记时，使用同一条帖子内的作者链接和时间链接识别主帖。引用帖按引用 ID 和发布时间匹配流速。
- 权限不变，继续使用 X 页面已返回的数据。

## 1.0.3 更新提交（防止标题反复改写）

- X 持续恢复标题未读数时，限制插件改写频率并停止争抢，减少页面卡死风险。

## 1.0.2 更新提交（恢复信息流浏览量）

- 沿用原商店条目和 1.0.1 的渲染调度修复。
- 开启「帖子流速」后，若 X 隐藏总浏览量，插件会在操作栏补上，悬停可看完整数字。窄栏时总数单独显示在按钮上方。
- 只使用 X 已返回的浏览量。权限、网络请求和隐私声明不变。


## 1.0.1 更新提交（修复卡死）

- 上传包：`dist/xpandmax-1.0.1-chrome-web-store.zip`。沿用已有条目 ID `dckjdeemcnjccfbinnmncalmoajleboo`，不要新建插件。
- 只改渲染调度：新增 `extension/pace.js`。别的脚本反复撤销或改写插件节点时（同时装着旧版 XpandMax、翻译类扩展等），渲染从逐帧降为低频，页面不再卡死。
- 权限、功能、弹窗、商店文案、截图、审核测试说明均无变化，后台不需要手动改任何字段。
- 官网版本号在 1.0.1 过审上架后再改。


## 1.0.0 更新提交（更名 XPand）

- 上传包：`dist/xpandmax-1.0.0-chrome-web-store.zip`。沿用已有条目 ID `dckjdeemcnjccfbinnmncalmoajleboo`，不要新建插件。
- 插件名和简介改由 `extension/_locales/` 提供：`default_locale` 为 `zh_CN`，另有 `en`。上传后商店后台会出现英文条目，需要补英文的详细介绍（`listing-description-en.txt`）、英文截图和英文宣传图。
- 中文条目：名称、简短描述、详细介绍按 `listing-zh-CN.txt` 替换；截图换成 `screenshots/zh-CN/` 5 张，宣传图换成 `promo/zh-CN-440x280.jpg`。旧的 `screenshot-*.jpg` 和 `promo-440x280.png` 已删除，后台里的旧图也要删掉。
- 单一用途、站点权限、storage 权限、可选站点权限理由新增了特别关注相关说明，按 `listing-zh-CN.txt` 更新；审核测试说明按新弹窗结构重写，中英文各一份。
- 弹窗默认中文，底部可切换英文；选择保存在扩展页面自己的 localStorage。
- 弹窗右上角新增总开关（存储键 `extensionEnabled`，默认开）：关掉后所有功能停用、X 页面恢复原样。storage 权限理由已改为九个布尔设置，中英文审核步骤都加了这一条。
- 商店文案、截图、宣传图只能在开发者后台手动改，API v2 没有对应接口；包上传和送审见 [API.md](API.md)。上架后再把官网的版本号改成 1.0.0，并删除隐私页里「商店中显示为 XpandMax」那句。


## 0.9.2 更新提交

- 上传包：`dist/xpandmax-0.9.2-chrome-web-store.zip`。
- 沿用已有条目 ID `dckjdeemcnjccfbinnmncalmoajleboo`，不要新建插件。
- 描述、storage 权限理由、隐私处理和测试说明见 `listing-zh-CN.txt`。
- 截图使用上述两张 1280×800 图，均由本版真实资料展示脚本渲染虚构账号。
- 隐私政策：`https://xpandmax.com/privacy/`。显示开关和可选 API 配置（含 Key）保存在本机，不同步至云端；账号资料、关注状态及通知内容不持久化。
- 官方 API 发布命令及首次连接步骤见 [API.md](API.md)。本地打包不代表已经送审，以 API 返回和读回状态为准。
