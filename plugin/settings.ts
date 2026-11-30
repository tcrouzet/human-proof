import { t, getLocale } from './i18n';
import { Notice, PluginSettingTab, type Setting, type SettingDefinitionItem } from 'obsidian';
import { maxTimestampIntervalMinutes } from './checkpoint-sender';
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
        name: t('status'), desc: owner.status()
      }, {
        name: t('trackingMarkerColor'),
        render: setting => {
          const color = owner.trackingMarkerColor;
          setting.addDropdown(dropdown => dropdown.addOption('theme', t('themeAccentColor'))
            .addOption('custom', t('customColor')).setValue(color ? 'custom' : 'theme').onChange(mode => {
              void owner.setTrackingMarkerColor(mode === 'custom' ? '#d74d4d' : undefined)
                .catch(error => new Notice(String(error))).finally(() => this.update());
            }));
          if (color) setting.addColorPicker(picker => picker.setValue(color).onChange(value => {
            void owner.setTrackingMarkerColor(value).catch(error => {
              new Notice(String(error));
              picker.setValue(owner.trackingMarkerColor ?? color);
            });
          }));
        }
      }, {
        name: t('excludedPaths'), desc: t('excludedPathsHelp'),
        render: setting => this.renderExclusionList(setting, 'paths')
      }, {
        name: t('excludedPrefixes'), desc: t('excludedPrefixesHelp'),
        render: setting => this.renderExclusionList(setting, 'prefixes')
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
      heading: t('timestampSettings'),
      items: [{
        name: t('timestampMode'),
        render: setting => {
          setting.addDropdown(dropdown => dropdown.addOption('manual', t('timestampManual'))
            .addOption('automatic', t('timestampAutomatic')).setValue(owner.timestampMode).onChange(mode => {
              void owner.setTimestamping(mode === 'automatic' ? 'automatic' : 'manual', owner.timestampIntervalMinutes)
                .catch(error => new Notice(String(error))).finally(() => this.update());
            }));
        }
      }, ...(owner.timestampMode === 'automatic' ? [{
        name: t('timestampInterval'), desc: t('timestampIntervalHelp'),
        render: (setting: Setting) => {
          setting.addText(input => {
            input.setValue(String(owner.timestampIntervalMinutes));
            input.inputEl.type = 'number';
            input.inputEl.min = '1';
            input.inputEl.max = String(maxTimestampIntervalMinutes);
            input.inputEl.step = '1';
            input.inputEl.setAttribute('aria-label', t('timestampInterval'));
            input.inputEl.addEventListener('change', () => {
              void owner.setTimestamping(owner.timestampMode, input.inputEl.valueAsNumber).catch(error => {
                new Notice(error instanceof Error ? error.message : String(error));
                input.setValue(String(owner.timestampIntervalMinutes));
              });
            });
          });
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

  private renderExclusionList(setting: Setting, kind: 'paths' | 'prefixes'): void {
    const value = () => [...this.owner.exclusions[kind]].join('\n');
    setting.addTextArea(input => {
      input.setValue(value());
      input.inputEl.rows = 3;
      input.inputEl.setAttribute('aria-label', t(kind === 'paths' ? 'excludedPaths' : 'excludedPrefixes'));
      input.inputEl.addEventListener('change', () => {
        void this.owner.setExclusions(kind, input.getValue()).then(() => input.setValue(value())).catch(error => {
          new Notice(String(error));
          input.setValue(value());
        });
      });
    });
  }
}
