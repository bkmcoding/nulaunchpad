export function ExtensionSettingsLink({ className = '' }: { className?: string }) {
    return (
        <a
            href="/panel/extensions"
            className={`nlp:font-medium nlp:text-foreground nlp:underline nlp:underline-offset-4 ${className}`.trim()}
        >
            Admin → Extensions → NuLaunchpad → Settings
        </a>
    );
}
