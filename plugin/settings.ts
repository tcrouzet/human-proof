import { t, getLocale } from './i18n';
import { Notice, PluginSettingTab, type Setting, type SettingDefinitionItem } from 'obsidian';
import { FolderSuggest } from './obsidian-toolbox/src/ui/folder-picker';
import type HumanProofPlugin from './main';

export class HumanProofSettings extends PluginSettingTab {
  override icon = 'human-proof';

  constructor(private readonly owner: HumanProofPlugin) { super(owner.app, owner); }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const { owner } = this;
    const recorder = owner.recorder;
    return [{
      type: 'group',
      heading: t('recordingHeading'),
      items: [{
        name: t('trackedFolders'),
        desc: t('trackedFoldersHelp'),
        render: setting => {
          setting.addButton(button => button.setButtonText(t('addFolder')).onClick(() => {
            new FolderSuggest(owner.app, folder => {
              void owner.setTrackedFolders([...owner.trackedFolders, folder.path]).then(() => this.update())
                .catch(error => new Notice(error instanceof Error ? error.message : String(error)));
            }, { root: t('vaultRoot'), chooseLocation: t('chooseTrackedFolder') },
            folder => owner.canTrackFolder(folder.path) && !owner.trackedFolders.includes(folder.path)).open();
          }));
        }
      }, ...owner.trackedFolders.map(folder => ({
        name: folder,
        render: (setting: Setting) => {
          setting.addButton(button => button.setButtonText(t('remove')).onClick(() => {
            void owner.setTrackedFolders(owner.trackedFolders.filter(current => current !== folder)).then(() => this.update())
              .catch(error => new Notice(error instanceof Error ? error.message : String(error)));
          }));
        }
      })), {
        name: t('status'), desc: owner.status()
      }, ...(recorder ? [{
        name: t('diagnostics'),
        desc: t('diagnosticsSummary', {
          count: recorder.transactions.toLocaleString(getLocale()), p95: recorder.p95Ms.toLocaleString(getLocale(), { minimumFractionDigits: 3, maximumFractionDigits: 3 }),
          maximum: recorder.maximumMs.toLocaleString(getLocale(), { minimumFractionDigits: 3, maximumFractionDigits: 3 }), pending: Math.ceil(recorder.pending / 1024).toLocaleString(getLocale())
        }),
        render: (setting: Setting) => {
          setting.addButton(button => button.setButtonText(t('refresh')).onClick(() => this.update()));
        }
      }] : [])]
    }, {
      type: 'group',
      heading: t('replay'),
      items: [{
        name: t('doomedEnabled'),
        desc: t('doomedEnabledHelp'),
        render: setting => {
          setting.addToggle(toggle => toggle.setValue(owner.doomedEnabled).onChange(enabled => {
            void owner.setDoomedEnabled(enabled).catch(error => new Notice(error instanceof Error ? error.message : String(error)));
          }));
        }
      }, {
        name: t('doomedColor'),
        desc: t('doomedColorHelp'),
        render: setting => {
          setting.addColorPicker(picker => picker.setValue(owner.doomedColor).onChange(color => {
            void owner.setDoomedColor(color).catch(error => new Notice(error instanceof Error ? error.message : String(error)));
          }));
        }
      }, {
        name: t('pauseThreshold'),
        desc: t('pauseThresholdHelp'),
        render: setting => {
          setting.addText(text => {
            text.inputEl.type = 'number';
            text.inputEl.min = '0';
            text.inputEl.step = 'any';
            text.setValue(String(owner.pauseThresholdSeconds)).onChange(value => {
              const seconds = Number(value);
              const valid = value.trim() !== '' && Number.isFinite(seconds * 1000) && seconds > 0;
              text.inputEl.setCustomValidity(valid ? '' : t('positiveSeconds'));
              if (valid) void owner.setPauseThresholdSeconds(seconds)
                .catch(error => new Notice(error instanceof Error ? error.message : String(error)));
            });
          });
        }
      }]
    }];
  }
}
