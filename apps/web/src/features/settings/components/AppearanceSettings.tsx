import React, { useEffect, useState } from 'react'
import {
    applyThemePreference,
    resolveThemePreference,
    THEME_CHANGE_EVENT,
    type ThemePreference,
} from '@lib/theme'

const OPTIONS: Array<{ value: ThemePreference; label: string; testId: string }> = [
    { value: 'light', label: 'Light', testId: 'appearance-option-light' },
    { value: 'dark', label: 'Dark', testId: 'appearance-option-dark' },
    { value: 'system', label: 'System', testId: 'appearance-option-system' },
]

const AppearanceSettings: React.FC = () => {
    const [preference, setPreference] = useState<ThemePreference>(resolveThemePreference)

    useEffect(() => {
        const syncPreference = () => {
            setPreference(resolveThemePreference())
        }

        window.addEventListener(THEME_CHANGE_EVENT, syncPreference)
        return () => {
            window.removeEventListener(THEME_CHANGE_EVENT, syncPreference)
        }
    }, [])

    const handleChange = (next: ThemePreference) => {
        applyThemePreference(next)
        setPreference(next)
    }

    return (
        <div data-testid="appearance-settings">
            <p className="text-sm text-text-secondary mb-2">Appearance</p>
            <div
                role="radiogroup"
                aria-label="Appearance"
                className="flex flex-wrap gap-2"
            >
                {OPTIONS.map((option) => {
                    const selected = preference === option.value
                    return (
                        <label
                            key={option.value}
                            data-testid={option.testId}
                            className={[
                                'inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm cursor-pointer transition-colors',
                                selected
                                    ? 'border-accent/50 bg-accent-subtle text-text-primary'
                                    : 'border-border-subtle bg-bg-secondary text-text-secondary hover:border-accent/30 hover:text-text-primary',
                            ].join(' ')}
                        >
                            <input
                                type="radio"
                                name="appearance"
                                value={option.value}
                                checked={selected}
                                onChange={() => handleChange(option.value)}
                                className="h-4 w-4 border-border bg-elevated text-accent focus:ring-accent/40"
                            />
                            <span>{option.label}</span>
                        </label>
                    )
                })}
            </div>
            <p className="mt-2 text-xs text-text-quiet">
                System follows your device appearance setting.
            </p>
        </div>
    )
}

export default AppearanceSettings
