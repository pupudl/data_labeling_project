# 数据标注项目（Flask + Three.js BVH）

## 目录结构
```
.
├─ app.py                      # Flask 后端
├─ requirements.txt            # 依赖
├─ tasks.db                    # 运行后生成的 SQLite 数据库
├─ templates/
│  └─ index.html               # 前端页面
├─ static/
│  ├─ js/
│  │  └─ viewer.js            # 三维视图与交互逻辑
│  └─ css/
│     └─ styles.css
├─ data/
│  └─ bvh/                     # 放置 .bvh 文件的目录
└─ annotations/                # 提交的 .json 标注输出目录
```

## 快速开始
1. 安装依赖
```bash
pip install -r requirements.txt
```

2. 准备数据
- 将待标注的 `.bvh` 文件放到 `data/bvh/` 目录下。
- 首次启动会自动扫描目录并同步到 `tasks.db`。

3. 启动服务
```bash
python app.py
```
默认地址：`http://127.0.0.1:8080`

## 功能说明
- 任务分配：`/api/next_task?annotator=A`，基于租约（默认24小时）分配，避免多人冲突；超时会重新分配。
- 提交标注：`POST /api/submit_annotation` 保存到 `annotations/xxx.json` 并标记任务完成。
- 释放任务：`POST /api/release_task` 主动释放当前任务。
- 统计：`GET /api/stats`
- BVH 文件：`GET /api/task/<id>/bvh`

## 前端标注项
- 3D 视图播放 BVH（three.js + BVHLoader）。
- 选择有效片段：滑动条 + 开始/结束帧输入。
- 是否原地：勾选框。
- 文本描述：多行输入。
- 提交：生成 `同名.json` 输出。

## 配置
环境变量：
- `HOST`（默认 `127.0.0.1`）
- `PORT`（默认 `8080`）
- `TASK_LEASE_HOURS`（默认 `24`）

## 备注
- 前端帧数以 30fps 粗略估计；若需精准帧数，可在后端解析 BVH 帧率并返回。
- 若需要用户登录/鉴权，可在 API 层加入鉴权机制并限制静态资源访问。


