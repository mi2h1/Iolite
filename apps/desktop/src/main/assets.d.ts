/** electron-vite の「?asset」：ファイルを out/ に写し、その場所を返す */
declare module '*?asset' {
  const file: string;
  export default file;
}
