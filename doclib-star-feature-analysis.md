# 文档库「收藏」功能分析报告

> 来源：`海智伙伴v1.7-文档库正式版-2026-11-17.html`（前端模拟原型）
> 分析范围：收藏数据模型、入口、交互路径、UI 表现与行为细节

## 一、结论速览

原型中的收藏功能是**轻量级个人标记**，不涉及分享/权限，分布在**两套数据、三个入口**：

| 所在视图 | 数据源 | 收藏入口 | 收藏筛选方式 |
|---|---|---|---|
| 文档库右栏（最近 / 我的文档 / 文件夹） | `LIBRARY[]`（`star` + `starTime`） | 行尾 `···` → 收藏 / 取消收藏 | 顶部标签页「我的收藏」 |
| 本地产物视图（工作空间→任务→产物） | `LOCAL_TASKS[].files[]`（`star`） | 行尾 `···` → 收藏 / 取消收藏 | 工具栏「我的收藏」复选框 |
| 文件详情（弹窗/抽屉） | 同上 | 无操作，仅展示 | — |

## 二、数据模型

### 2.1 文档库条目（`LIBRARY`，约 1824-1832 行）

```js
{ id:'lb-2', title:'M2+ 催收策略建议表.xlsx', ...,
  star:true,          // 收藏标记
  starTime:'10 分钟前' // 收藏时间（仅收藏后存在）
}
```

- 初始两条已收藏：`lb-2`（10 分钟前）、`lb-4`（1 小时前）
- 其余条目无 `star` 字段（falsy = 未收藏）

### 2.2 本地产物文件（`LOCAL_TASKS`，约 1854 行起）

```js
{ n:'M2+客群催收策略建议表.xlsx', k:'sheet', owner:'李 明', time:'6 天前', size:'486 KB', star:true }
```

- **只有 `star` 布尔值，没有 `starTime`**（本地产物视图列表也不显示收藏时间列）

### 2.3 视图状态（`S.lib`，约 1954-1956 行）

```js
lib:{ node:'recent', tab:'visited', ..., starOnly:false, ... }
```

- `tab`：`visited`（最近访问）/ `starred`（我的收藏）——文档库右栏
- `starOnly`：本地产物视图的"我的收藏"过滤开关

## 三、UI 表现

### 3.1 文档库右栏：「我的收藏」标签页（`LIB_TABS`，1847 行）

- 标签栏两个页签：**最近访问 / 我的收藏**（`.lib-tab`，选中态底部品牌色 2px 下划线）
- 切换逻辑：`case 'lib-tab': S.lib.tab=d.id; renderLibrary();`（4470 行）
- 进入任一左栏节点时重置回"最近访问"：`case 'lib-node': ... S.lib.tab='visited'`（4402 行）

**收藏过滤**（`libFiltered()`，2857-2869 行）：

```js
if(L.tab==='starred'&&!x.star) return false;
```

**表格列切换**（`libRowsHtml`，2871-2882 行）：
- 普通页签：`名称 / 所有者 / 位置 / 最近访问 / 操作`
- 收藏页签：`名称 / 所有者 / 位置 / **收藏时间** / 操作`（第四列改为 26% 宽，显示 `x.starTime`）

**星标**：已收藏条目的文件名后显示金色五角星（`ic('star')`），样式 `.lib-tbl .star`：
```css
color:#d99b2b; fill:currentColor; stroke:currentColor;
```

**空状态**（收藏页签无数据时）：
> 「暂无收藏的资料，可在最近访问或文档库中通过「更多操作 → 收藏」添加」

### 3.2 文档库右栏：「更多操作」菜单（`lib-libmenu`，4555-4563 行）

行尾 `···` 弹出菜单，内容随收藏状态变化：

```js
const mh = (S.lib.tab==='starred' || it.star)
  ? '取消收藏'                        // 仅一项
  : '收藏' + '删除'（红色）；         // 未收藏时还有删除
```

- 已收藏 / 收藏页签内：只显示「取消收藏」
- 未收藏：显示「收藏」+「删除」两项
- 无"重命名/移动/复制链接"等其他项（原型里 `lib-lib-copylink` 有处理但菜单未挂接）

### 3.3 本地产物视图：工具栏「我的收藏」复选框（`renderLocalArtifacts`，2965-2972 行）

```html
<span class="lib-starline {on}" data-act="lib-star-only">
  <span class="bx">✓</span>我的收藏
</span>
```

- 位置：类型筛选 pill + 搜索框 之后、文件计数之前
- 形态：方形勾选框 + 文字，勾选后品牌色实底白勾（`.lib-starline.on .bx`）
- 切换：`case 'lib-star-only': S.lib.starOnly=!S.lib.starOnly; renderLibrary();`（4524 行）
- 过滤：`if(L.starOnly&&!f.star) return false;`（2936 行）
- 效果：与类型筛选、搜索词叠加过滤；分组标题仍显示，但组内无匹配文件时整组隐藏

### 3.4 本地产物视图：「更多」菜单（`lib-rowmenu`，4529-4537 行）

行尾（大小列右侧）`···` 弹出：
- `添加到任务`
- `打开文件夹`
- `收藏 / 取消收藏`（根据 `curStar` 显示，`lib-star-file` 切换）
- 无删除、无重命名（重命名入口在别处 `lib-rename`）

### 3.5 详情浮层中的收藏（只读）

| 详情形态 | 收藏展示 | 可操作 |
|---|---|---|
| 本地产物文件弹窗 `libLocalFileModal`（2905-2912 行） | `收藏：已收藏 / 未收藏` KV 行 | 否 |
| 文档库列表项弹窗 `libraryModal`（3562-3571 行） | 不展示 | 否 |
| 文档预览右侧抽屉 `renderDocDrawer`（3639-3662 行） | 不展示 | 否 |

## 四、交互行为

### 4.1 文档库条目收藏（`lib-lib-star` / `lib-lib-unstar`，4565-4576 行）

```js
case 'lib-lib-star': {
  closePop();
  const si=LIBRARY.find(v=>v.id===d.id);
  if(si&&!si.star){ si.star=true; si.starTime='刚刚'; }   // 收藏时间写为"刚刚"
  renderLibrary(); toast('已收藏','ok'); break;
}
case 'lib-lib-unstar': {
  closePop();
  const ui=LIBRARY.find(v=>v.id===d.id);
  if(ui){ ui.star=false; ui.starTime=''; }                // 清空收藏时间
  renderLibrary(); toast('已取消收藏','ok'); break;
}
```

- 收藏后 `starTime` 固定写为「刚刚」（无真实时间计算）
- 操作后**整页重渲染**（`renderLibrary`）+ toast 提示

### 4.2 本地产物文件收藏（`lib-star-file`，4549-4554 行）

```js
case 'lib-star-file': {
  closePop();
  let nowStar=false;
  LOCAL_TASKS.forEach(g=>g.files.forEach(f=>{ if(f.n===d.n){ f.star=!f.star; nowStar=f.star; } }));
  renderLibrary(); toast(nowStar?'已收藏':'已取消收藏','ok'); break;
}
```

- 直接取反切换，无时间戳
- 同样整页重渲染 + toast

### 4.3 行为小结

- 所有收藏操作都是**单条 toggle**，无批量收藏
- 收藏状态**即时生效**，无二次确认、无撤销
- 收藏不影响文件本体（不移动、不复制）
- 无收藏上限、无专属"收藏夹"目录

## 五、边界与产品缺口（原型现状）

1. **收藏时间不真实**：文档库写死「刚刚」，本地产物无时间字段
2. **详情页不可收藏**：三个详情形态中两个不展示收藏，弹窗只读
3. **无批量收藏**：批量操作栏只有"添加到任务 / 下载到本地 / 清除"
4. **无收藏入口的快捷方式**：收藏藏在 `···` 菜单第二/第三位，无行内星标点击切换（星标仅是展示，不可点）
5. **左栏节点切换会重置收藏页签**：从"我的收藏"点左栏任意节点，回到"最近访问"
6. **本地产物与文档库收藏互不相通**：`LOCAL_TASKS` 和 `LIBRARY` 是两套数据，同一文件在两个视图的收藏状态可能不一致（原型数据里同名文件各自维护）
7. **收藏页签仍受类型筛选影响**：`L.type` 过滤在 starred 之前执行，切到收藏页签后类型筛选仍生效（原型未在 UI 上提示）

## 六、与 hi-buddy 现状的对照

- 后端 `hi-buddy-doclib-kit` 目前提供 list / search / read / status 工具，**未包含收藏能力**（无 star / favorite 相关字段或工具）
- 若按原型实现，需要：
  - 文档条目增加 `star` / `star_time` 元数据持久化
  - 列表接口支持 `starred` 过滤与 `star_time` 排序/展示
  - UI 侧两处入口（文档库页签 + 本地产物复选框）与菜单动作
  - 详情页是否支持收藏切换（产品需确认，原型为只读）
