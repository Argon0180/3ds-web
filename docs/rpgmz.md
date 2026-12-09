# RPGツクールMZ作品（試作）

自分で持っているRPGツクールMZ作品のブラウザー部分を、非公開ライブラリ（ログイン必須の `/library/*`）に入れて、端末内から遊ぶ機能です。3DS用の画面とは別の画面（`rpgmz.html`）で動きます。

## PCでの変換

```
python -X utf8 azahar-web/scripts/make-rpgmz-package.py "<ゲームのフォルダー>" "<題名>" work/rpgmz-build <ライブラリの出力先>
```

- 元のフォルダーは読むだけです。`index.html` と `audio css data effects fonts icon img js movies` だけを1つのアーカイブ（`RPGMZPK1`）にまとめ、NW.js本体（Game.exe・dll・pak・locales・swiftshader など）、`save/`、ログは入れません。
- アーカイブは `make-library.py` と同じ 24 MiB の部品に分けられ、`manifest.json` と `index.json` に `"kind": "rpgmz"` が付きます。部品の公開手順は3DSのゲームと同じです（`scripts/stage-cloudflare.py` の第3引数）。

## 端末での動き

1. ゲーム一覧の「ダウンロード」で部品を OPFS に保存（3DSと同じ。SHA-256で確認、中断しても続きから）。
2. 続けて、アーカイブを Cache Storage `gb3ds-rpgmz-<id>` にファイルごとに展開し、OPFS 側のアーカイブは0バイトに切り詰めて容量を空けます。
3. 「起動」で `rpgmz.html?id=<id>` を開き、ゲームは同じオリジンの iframe（`rpgmz/<id>/index.html`）で動きます。`offline-sw.js` が `rpgmz/<id>/…` を端末内のキャッシュだけから返す（ネットワークへは行かない）ので、オフラインで動き、遊んでいる間の Cloudflare へのリクエストはありません。ファイル名の大文字・小文字は区別しません（Windowsで作られた作品のため）。
4. 画面は作品標準のタッチ操作。左上の「≡」で、ホームへ戻る・再読み込み・PCのセーブの取り込み。

## セーブ

- 作品自身の localforage（IndexedDB `localforage`、キー `rmmzsave.<gameId>.<名前>`）。3DSのセーブとは別で、作品ごとに gameId で分かれます。
- PCの `save/*.rmmzsave` を取り込めます。ブラウザー内に同じ番号のセーブがあるときは上書きせずに飛ばし、`global` はセーブ一覧の該当スロットだけを書き足します。

## 削除

- 「…」の「端末から削除」で、その作品の展開済みキャッシュも消えます。ログアウト（端末内のライブラリを削除）では `gb3ds-rpgmz-*` をすべて消します。どちらもセーブ（localforage）は消しません。
