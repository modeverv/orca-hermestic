# orca-hermestic

議長のチャットと1枚のパネルだけで、Claude・Codex・Antigravity の合議を進めるOrcaプラグインです。どの議題も、最後にHTMLの成果物が1つ残ります。

<img src="assets/panel.png" width="380" alt="議論中のパネル。残り時間、参加者、発言が時系列に並ぶ">

*Run a timed discussion between Claude, Codex and Antigravity inside Orca. You talk only to the chair's chat, watch one panel, and every topic ends with a single HTML report. The interface and prompts are in Japanese; prompts can be edited in the panel.*

## 入れ方
```
orca plugin install modeverv/orca-hermestic
```
許可の一覧が出るので、確かめてから、表示されたコマンド（`--approve …` 付き）で入れます。更新は `orca plugin update modeverv.hermestic` です。

必要なもの: Orca 1.4.291 以上と、ログイン済みの `claude`（議長に必須）。`codex` と `agy` は、あれば参加者に選べます。確認したのは macOS だけです。

## 使い方
1. パネル「Hermestic」の「新しい議題」に、議題・時間・参加者を入れて始める。
2. 議長のチャットが開く。意見や質問はそこに書く（`@opus2` や `@all` で名指しできる）。
3. 発言はパネルの「議事」に時系列で出る。「いま結論へ」「＋5分」「中止」も選べる。
4. 時間が来ると全員が最終見解を出し、議長がHTMLを書いて開く。

参加者は1行で書けます: `opus x3, agy x2` / `opus = 広げる, codex = 反対する` / `codex:モデル名`

「設定」で、基本プロンプト・発言のきまり・最終見解のきまり・議長の手引き・役割を変えられます。保存すると次の発言から効きます（議長の手引きは次の議題から）。

## 決まりごと
- 時間は目安です。話している途中の人を少し待ち、最終見解を集めるので、数分延びることがあります。
- 参加者はPCの中とWebを自由に調べられます。ホーム以下への書き込みと、SSHなどの鍵の読み取りはOSの機能で止めています。Claude と Antigravity の参加者は macOS だけで動きます。
- 見張り（AIではなく決まった規則）が、止まった議論を起こし直し、番を忘れた議長に声をかけます。3回でだめなら通知します。
- 記録は `<作業フォルダ>/hermestic/<日時>/`、設定は `~/.hermestic/` にあります。
- 参加者の数だけ、それぞれのCLIの利用枠を使います。

## 入れる前に知っておくこと
- プラグインのコードと参加者のAIは、あなたのアカウントの権限で動きます。参加者は、鍵の置き場所（`.ssh`、`.aws` など）を除いて、PCの中のファイルを読めます。読んだ内容は、そのAIの提供元に送られます。
- 書き込みの禁止は、参加者のAIに対するものです。議長は普通のClaudeのチャットなので、あなたのClaudeの許可設定に従います。
- 見られて困る資料があるPCでは、「設定」の基本プロンプトで調べる範囲を絞れます。ただし、これはお願いであって、OSの制限ではありません。

## 確かめる
`node --test test/*.test.mjs` と `orca plugin validate .`

## ライセンス
MIT
