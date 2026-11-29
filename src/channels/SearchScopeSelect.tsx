import { WindowSelect } from "../controls/WindowSelect.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { JoinedTeam } from "../mattermost/joined-teams.ts";
import { searchCopy } from "./search-copy.ts";

export function SearchScopeSelect({
  teams,
  team,
  scope,
  language,
  disabled,
  change,
}: {
  teams: readonly JoinedTeam[];
  team: JoinedTeam;
  scope: JoinedTeam | null;
  language: EntryLanguage;
  disabled?: boolean;
  change: (scope: JoinedTeam | null) => void;
}) {
  const text = searchCopy[language];
  const options: { value: string; label: string; disabledReason?: string }[] =
    teams.map((option) => {
      const name = option.displayName || option.name;
      return {
        value: option.id,
        label: option.id === team.id ? text.currentScope(name) : name,
      };
    });
  const current = options.findIndex(({ value }) => value === team.id);
  if (current > 0) options.unshift(...options.splice(current, 1));
  if (scope && !teams.some(({ id }) => id === scope.id)) {
    options.unshift({
      value: scope.id,
      label: scope.displayName || scope.name,
      disabledReason: text.teamUnavailable,
    });
  }
  options.push({ value: "", label: text.all });
  return (
    <div className="search-scope">
      <WindowSelect
        label={text.scope}
        options={options}
        value={scope?.id ?? ""}
        disabled={disabled}
        onChange={(value) => {
          if (value === "") change(null);
          else {
            const found = teams.find((option) => option.id === value);
            if (found) change(found);
          }
        }}
      />
    </div>
  );
}

export function SearchScopeNote({
  removed,
  language,
}: {
  removed: readonly string[];
  language: EntryLanguage;
}) {
  return (
    <p role="status" className="search-scope-note">
      {searchCopy[language].scopeReset(
        new Intl.ListFormat(language).format(removed),
      )}
    </p>
  );
}
