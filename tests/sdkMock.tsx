import { createContext, useContext, useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { vi } from 'vitest';
import { Globe } from 'lucide-react';

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent';

export function definePterodactylExtension(extension: unknown) {
    return extension;
}

export function Button({
    children,
    isSecondary,
    isLoading,
    size,
    color,
    ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
    isSecondary?: boolean;
    isLoading?: boolean;
    size?: string;
    color?: string;
}) {
    return (
        <button type="button" {...props} disabled={props.disabled || isLoading}>
            {isLoading ? 'Loading…' : children}
        </button>
    );
}

export function Badge({
    children,
    tone,
    variant,
}: {
    children: ReactNode;
    tone?: Tone;
    variant?: string;
}) {
    return <span data-tone={tone} data-variant={variant}>{children}</span>;
}

export function Card({
    children,
    title,
    actions,
    icon,
    bodyClassName,
    className,
}: {
    children?: ReactNode;
    title?: ReactNode;
    actions?: ReactNode;
    icon?: unknown;
    bodyClassName?: string;
    className?: string;
}) {
    return (
        <section className={className}>
            {(title || actions) && (
                <header>
                    {title && <h2>{title}</h2>}
                    {actions}
                </header>
            )}
            <div className={bodyClassName}>{children}</div>
        </section>
    );
}

export function PageContentBlock({ children, title }: { children: ReactNode; title?: string }) {
    return <main aria-label={title}>{children}</main>;
}

export function PageHeading({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
    return (
        <header>
            <h1>{title}</h1>
            {description && <p>{description}</p>}
            {actions}
        </header>
    );
}

export function Alert({ children, title, type }: { children: ReactNode; title?: string; type?: string }) {
    return (
        <div role="alert" data-type={type}>
            {title && <strong>{title}</strong>}
            {children}
        </div>
    );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
    return <input {...props} />;
}

export function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
    return <textarea {...props} />;
}

export function Select({
    options,
    value,
    onChange,
    placeholder,
    ...props
}: {
    options: Array<{ value: string; label: string }>;
    value?: string | null;
    onChange?: (value: string) => void;
    placeholder?: string;
    [key: string]: unknown;
}) {
    return (
        <select
            {...props}
            value={value ?? ''}
            onChange={(event) => onChange?.(event.target.value)}
            aria-label={props['aria-label'] as string | undefined}
        >
            {placeholder && <option value="">{placeholder}</option>}
            {options.map((option) => (
                <option key={option.value} value={option.value}>
                    {option.label}
                </option>
            ))}
        </select>
    );
}

export function Switch({
    checked,
    onChange,
    label,
    description,
}: {
    checked: boolean;
    onChange: (checked: boolean) => void;
    label: string;
    description?: string;
}) {
    return (
        <label>
            <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
            <span>{label}</span>
            {description && <span>{description}</span>}
        </label>
    );
}

export function Spinner({ centered }: { centered?: boolean; size?: string }) {
    return <span role="status" data-centered={centered}>Loading…</span>;
}

export function Stat({
    label,
    value,
    limit,
    unavailable,
}: {
    label: string;
    value: string;
    limit?: string;
    icon?: unknown;
    meter?: number | null;
    tone?: string;
    unavailable?: boolean;
}) {
    return (
        <div data-testid={`stat-${label.toLowerCase()}`}>
            <span>{label}</span>
            <span>{unavailable ? '—' : value}</span>
            {limit && <span>{limit}</span>}
        </div>
    );
}

export function PanelLink({
    children,
    destination,
    ...props
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & { destination?: unknown }) {
    const target = destination && typeof destination === 'object'
        ? destination as {
            to?: string;
            screen?: string;
            params?: Record<string, string>;
            search?: Record<string, string>;
        }
        : null;
    const href = target?.to ? String(target.to) : '#';

    return (
        <a
            href={href}
            data-screen={target?.screen}
            data-params={target?.params ? JSON.stringify(target.params) : undefined}
            data-search={target?.search ? JSON.stringify(target.search) : undefined}
            {...props}
        >
            {children}
        </a>
    );
}

export const navigateMock = vi.fn(async () => undefined);

export function usePanelNavigate() {
    return navigateMock;
}

export function NamedIcon({ name, fallback: Fallback = Globe }: { name: string; fallback?: typeof Globe; [key: string]: unknown }) {
    return <span data-icon={name}><Fallback aria-hidden /></span>;
}

function DialogRoot({
    open,
    title,
    description,
    children,
    onClose,
    hideCloseIcon,
    preventExternalClose,
}: {
    open: boolean;
    title?: string;
    description?: string;
    children?: ReactNode;
    onClose?: () => void;
    hideCloseIcon?: boolean;
    preventExternalClose?: boolean;
}) {
    useEffect(() => {
        if (!open || preventExternalClose) {
            return;
        }

        const handleEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                onClose?.();
            }
        };

        document.addEventListener('keydown', handleEscape);

        return () => document.removeEventListener('keydown', handleEscape);
    }, [open, preventExternalClose, onClose]);

    if (!open) {
        return null;
    }

    return (
        <div
            role="dialog"
            aria-label={title}
            data-prevent-external-close={preventExternalClose ? 'true' : undefined}
            data-hide-close-icon={hideCloseIcon ? 'true' : undefined}
        >
            <div data-testid="dialog-scroll-body" style={{ overflowY: 'auto' }}>
                <h2 data-part="title">{title}</h2>
                {description && <p>{description}</p>}
                {children}
            </div>
            <button
                type="button"
                aria-label={`Dismiss ${title ?? 'dialog'}`}
                onClick={() => {
                    if (!preventExternalClose) {
                        onClose?.();
                    }
                }}
            >
                Outside
            </button>
            {!hideCloseIcon && (
                <button type="button" aria-label={`Close ${title ?? 'dialog'}`} onClick={onClose}>
                    Close
                </button>
            )}
        </div>
    );
}

function DialogFooter({ children }: { children: ReactNode }) {
    return <footer>{children}</footer>;
}

function DialogConfirm({
    open,
    title,
    children,
    confirm,
    pending,
    onConfirmed,
    onClose,
}: {
    open: boolean;
    title: string;
    children?: ReactNode;
    confirm?: string;
    pending?: boolean;
    onConfirmed?: () => void;
    onClose?: () => void;
}) {
    if (!open) {
        return null;
    }

    return (
        <div role="dialog" aria-label={title}>
            <h2>{title}</h2>
            <div>{children}</div>
            <button type="button" disabled={pending} onClick={onConfirmed}>{confirm ?? 'Confirm'}</button>
            <button type="button" onClick={onClose}>Cancel</button>
        </div>
    );
}

export const Dialog = Object.assign(DialogRoot, {
    Footer: DialogFooter,
    Confirm: DialogConfirm,
});

export const toast = {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
};

export function httpErrorToHuman(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }

    return 'The request failed.';
}

export const invalidateServerData = vi.fn(async () => undefined);

export const http = {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
};

export function useCurrentUser() {
    return { rootAdmin: true, uuid: 'user-1', username: 'admin' };
}

export function useServerResources() {
    return {
        data: {
            attributes: {
                current_state: 'running',
                resources: {
                    memory_bytes: 512 * 1024 * 1024,
                    cpu_absolute: 12.5,
                    disk_bytes: 1024 * 1024 * 1024,
                    network_rx_bytes: 0,
                    network_tx_bytes: 0,
                    uptime: 90 * 60 * 1000,
                },
            },
        },
        isLoading: false,
        error: null,
    };
}

const QueryContext = createContext(null);
export function useQueryClient() {
    return useContext(QueryContext) ?? {
        invalidateQueries: vi.fn(),
    };
}
