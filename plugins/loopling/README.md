# loopling

在 Reveric 里用 [loopling API](https://loopling.ai/developers/docs/create-video-generation?lang=zh) 上的视频模型出片。用自己的 API Key，费用从自己的 loopling 账户扣。

- **API Key**：必填，在 https://loopling.ai/developers/keys?lang=zh 创建。「检查连接」会显示它的名字和账户余额。
- **API 地址**：默认 `https://loopling.ai`，经过自己的代理时才需要改。代理要原样转发 `Idempotency-Key` 请求头，丢了它，重复的提交会各生成一条。

## 模型

获取模型时读 `GET /v1/models`，里面的视频模型都在售。分辨率、时长、比例、首尾帧、参考文件的数量和长度、声音开关，都按这份清单逐个声明。读不到时报错，应用会留着上次的清单。

清单里没有的几条写在 `src/models.ts`：参考文件的格式和大小，哪些模型的参考声音可以单独给，Seedance 2.0 和 2.5 每段参考视频和声音的长度。

## 应用声明不了的限制

下面几种会照常提交，loopling 在下单之前拒绝，不扣费，原因写在任务上：

- 有的模型或分辨率（例如 4K）会临时关闭，过一会儿再提交；
- 有的模型（例如 Kling 4.0）要有首帧才能用自适应比例，带参考文件时请选固定比例；
- Gemini Omni 1.2 Flash 同时给首帧和尾帧时，最长 10 秒；
- MAGI-2.5 和 MAGI-2 的参考视频合计不能超过成片时长的两倍；
- 有的模型一次提交的文件合计不能超过 300 MB；
- 一个账户同时生成的条数有上限，满了要等前面的做完。

Seedance 2.5 的草稿没有声明，还没有在应用里试过。

## 一个任务只生成一条

提交时的 `Idempotency-Key` 就是任务的 id，同一个任务发几次都是同一条，只扣一次。没收到明确的回答时，插件用同一个键再问一次；还是说不清，就报 `submission_unknown`。第二次被拒也算说不清：Key 和限流在认出重复的键之前就检查，第一次可能已经下了单。

SDK 没有取消远端任务的接口。提交以后在应用里「停止等待」，loopling 那边仍会做完并扣费。

每次提交带 `metadata: {"client": "reveric"}`，让 loopling 知道请求来自 Reveric，里面没有用户信息。

## 开发

在仓库根目录：

```sh
npm test --prefix plugins/loopling
npm run check -- loopling
```
