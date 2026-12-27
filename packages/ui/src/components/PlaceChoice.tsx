/** プロジェクトに追加するフォルダを、Iolite のフォルダに写すか、いまの場所のまま使うかの選択 */
export function PlaceChoice({ copy, projects, disabled, onChange }: { copy: boolean; projects: string; disabled?: boolean; onChange(copy: boolean): void }) {
  return (
    <div className="folder-modes" role="radiogroup" aria-label="プロジェクトの場所">
      <label className="check">
        <input type="radio" name="project-place" checked={copy} onChange={() => onChange(true)} disabled={disabled} />
        <span>
          Iolite のフォルダにコピーして使用
          <small>{projects}（コミットしていない変更や .env も含めてコピーし、元のフォルダは残します）</small>
        </span>
      </label>
      <label className="check">
        <input type="radio" name="project-place" checked={!copy} onChange={() => onChange(false)} disabled={disabled} />
        いまの場所のまま使用
      </label>
    </div>
  );
}
