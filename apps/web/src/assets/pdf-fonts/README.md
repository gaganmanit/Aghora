The quotation PDF embeds the original Noto Sans Regular and Bold TrueType fonts. They cover the rupee symbol and the Latin text used in the proposal. The fonts are distributed under the SIL Open Font License in OFL.txt.

The original files are available from [Noto Sans Regular](https://github.com/notofonts/noto-fonts/blob/main/hinted/ttf/NotoSans/NotoSans-Regular.ttf) and [Noto Sans Bold](https://github.com/notofonts/noto-fonts/blob/main/hinted/ttf/NotoSans/NotoSans-Bold.ttf).

fonts.ts stores the unmodified TTF bytes as base64. Both fonts are bundled into the dynamically imported PDF renderer so the installed PWA can generate a proposal without a remote font request.
