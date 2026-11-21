// Local ambient contract for the Pterodactyl 2.0 Panel SDK.
//
// NuLaunchpad is built against the Panel's import map: `@pterodactyl/sdk` is
// supplied by the hosting Panel at runtime and is deliberately not bundled.
// The SDK package is not installed while building this repository, so this file
// is the local type surface for the host APIs the extension imports. It mirrors
// the generated Panel 2.0 SDK declarations; it is not an implementation and is
// not shipped in the extension archive.

declare module '@pterodactyl/sdk' {
  import type React from 'react';

  export interface ExtensionMeta {
    id: string;
    name?: string;
    version?: string;
  }

  export type ExtensionConfig = Record<string, unknown>;

  export interface ExtensionSlots {
    register(name: string, component: React.ComponentType<any>): void;
  }

  export interface ExtensionScreens {
    register(
      id: string,
      importer: () => Promise<{ default: React.ComponentType<any> }>
    ): void;
  }

  export interface ScreenComponentProps {
    pathname?: string;
    search?: string;
    params?: Record<string, string>;
  }

  export interface ExtensionSetupContext {
    meta: ExtensionMeta;
    config: ExtensionConfig;
    slots: ExtensionSlots;
    screens: ExtensionScreens;
  }

  export interface ExtensionDefinition {
    setup(context: ExtensionSetupContext): void;
  }

  export function definePterodactylExtension(
    definition: ExtensionDefinition
  ): ExtensionDefinition;

  export interface HttpResponse<T> {
    data: T;
  }

  export interface ExtensionHttp {
    get<T = any>(
      url: string,
      config?: Record<string, unknown>
    ): Promise<HttpResponse<T>>;
    post<T = any>(
      url: string,
      data?: unknown,
      config?: Record<string, unknown>
    ): Promise<HttpResponse<T>>;
    put<T = any>(
      url: string,
      data?: unknown,
      config?: Record<string, unknown>
    ): Promise<HttpResponse<T>>;
    delete<T = any>(
      url: string,
      config?: Record<string, unknown>
    ): Promise<HttpResponse<T>>;
  }

  export const http: ExtensionHttp;
  export function httpErrorToHuman(error: unknown): string;

  export const toast: {
    success: (message: string) => void;
    error: (message: string) => void;
  };

  export type PanelSearch = Record<
    string,
    string | number | boolean | null | undefined
  >;

  export interface CorePanelDestination {
    to: string;
    search?: PanelSearch;
    hash?: string;
    replace?: boolean;
    params?: Record<string, string>;
  }

  export interface ExtensionPanelDestination {
    extension: string;
    screen: string;
    params?: Record<string, string>;
    search?: PanelSearch;
    hash?: string;
    replace?: boolean;
  }

  export type PanelDestination =
    | CorePanelDestination
    | ExtensionPanelDestination;

  export interface PanelLinkProps
    extends Omit<React.ComponentPropsWithoutRef<'a'>, 'href'> {
    destination: PanelDestination;
    exact?: boolean;
    includeSearch?: boolean;
  }

  export function PanelLink(props: PanelLinkProps): React.ReactElement;

  export function usePanelNavigate(): (
    destination: PanelDestination
  ) => Promise<void>;

  export interface SdkUser {
    uuid: string;
    username: string;
    email: string;
    language: string;
    rootAdmin: boolean;
    avatar?: string | null;
    useTotp: boolean;
    createdAt: Date;
    updatedAt: Date;
    id?: number;
    firstName?: string;
    lastName?: string;
    externalId?: string | null;
  }

  interface SdkServerLimits {
    memory: number;
    swap: number;
    disk: number;
    io: number;
    cpu: number;
    threads: string | null;
    oom_disabled: boolean;
  }

  interface SdkServerAttributes {
    uuid: string;
    identifier: string;
    internal_id?: number;
    name: string;
    description?: string | null;
    node?: string;
    status?:
      | 'installing'
      | 'install_failed'
      | 'reinstall_failed'
      | 'suspended'
      | 'restoring_backup'
      | null;
    is_suspended?: boolean;
    is_installing?: boolean;
    is_transferring?: boolean;
    server_owner?: boolean;
    limits: SdkServerLimits;
    egg_tags?: string[];
    relationships?: Record<string, unknown>;
    created_at?: string;
    updated_at?: string;
    [key: string]: unknown;
  }

  export interface SdkServer {
    object: string;
    attributes: SdkServerAttributes;
    meta?: {
      is_server_owner?: boolean;
      user_permissions?: string[];
    };
  }

  export interface SdkServerResources {
    object: string;
    attributes: {
      current_state:
        | 'offline'
        | 'stopped'
        | 'starting'
        | 'running'
        | 'stopping';
      is_suspended: boolean;
      resources: {
        memory_bytes: number;
        disk_bytes: number;
        cpu_absolute: number;
        network_rx_bytes: number;
        network_tx_bytes: number;
        uptime: number;
      };
    };
  }

  export type SdkServerDataDomain =
    | 'server'
    | 'files'
    | 'fileContent'
    | 'startup'
    | 'backups'
    | 'resources';

  interface SdkQueryResult<T> {
    data: T | undefined;
    error: unknown;
    isLoading: boolean;
    isPending: boolean;
    refetch: (options?: unknown) => Promise<unknown>;
  }

  export function useServerResources<TData = SdkServerResources>(
    uuid: string,
    select?: (data: SdkServerResources) => TData
  ): SdkQueryResult<TData>;

  export function invalidateServerData(
    uuid: string,
    domains: readonly SdkServerDataDomain[]
  ): Promise<void>;

  export function useCurrentUser(): SdkUser;

  type UiTone =
    | 'neutral'
    | 'success'
    | 'warning'
    | 'danger'
    | 'info'
    | 'accent';

  export interface AlertProps {
    type: 'success' | 'info' | 'warning' | 'danger';
    title?: React.ReactNode;
    className?: string;
    children: React.ReactNode;
  }

  export const Alert: React.ComponentType<AlertProps>;

  export interface BadgeProps
    extends React.HTMLAttributes<HTMLSpanElement> {
    tone?: UiTone;
    size?: 'sm' | 'md';
    variant?: 'solid' | 'soft';
  }

  export const Badge: React.ComponentType<BadgeProps>;

  export interface ButtonProps
    extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    isLoading?: boolean;
    size?: 'xsmall' | 'small' | 'large' | 'xlarge';
    color?: 'green' | 'red' | 'orange' | 'primary' | 'grey';
    isSecondary?: boolean;
  }

  interface ButtonComponent extends React.FC<ButtonProps> {
    Text: React.FC<ButtonProps>;
    Danger: React.FC<ButtonProps>;
  }

  export const Button: ButtonComponent;

  export interface CardProps {
    title?: React.ReactNode;
    icon?: React.ComponentType<{ className?: string }>;
    actions?: React.ReactNode;
    loading?: boolean;
    className?: string;
    bodyClassName?: string;
    children?: React.ReactNode;
  }

  export const Card: React.ComponentType<CardProps>;
  export const Input: React.ComponentType<
    React.InputHTMLAttributes<HTMLInputElement>
  >;

  interface SelectOption {
    value: string | number;
    label: React.ReactNode;
    textLabel?: string;
    disabled?: boolean;
  }

  export interface SelectProps {
    id?: string;
    options?: SelectOption[];
    groups?: Array<{
      id?: string | number;
      label: string;
      options: SelectOption[];
    }>;
    value?: string | number | null;
    onChange?: (value: string | number) => void;
    disabled?: boolean;
    placeholder?: string;
    searchPlaceholder?: string;
    emptyMessage?: string;
    hasError?: boolean;
    multiple?: boolean;
  }

  export const Select: React.ComponentType<SelectProps>;

  export interface SpinnerProps {
    size?: 'small' | 'base' | 'large';
    centered?: boolean;
    isBlue?: boolean;
    children?: React.ReactNode;
  }

  export const Spinner: React.ComponentType<SpinnerProps>;

  export interface StatProps
    extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    label: string;
    value: React.ReactNode;
    limit?: React.ReactNode;
    icon?: React.ComponentType<{ className?: string }>;
    meter?: number | null;
    tone?: UiTone;
    variant?: 'tile' | 'inline';
    unavailable?: boolean;
  }

  export const Stat: React.ComponentType<StatProps>;

  export interface SwitchProps {
    checked: boolean;
    onChange: (checked: boolean) => void;
    disabled?: boolean;
    id?: string;
    name?: string;
    label?: string;
    description?: string;
    controlPosition?: 'start' | 'end';
    className?: string;
    'aria-label'?: string;
    'aria-labelledby'?: string;
  }

  export const Switch: React.ComponentType<SwitchProps>;

  export interface NamedIconProps
    extends Omit<React.ComponentPropsWithoutRef<'svg'>, 'name'> {
    name: string;
    fallback?: React.ComponentType<{ className?: string }>;
  }

  export const NamedIcon: React.ComponentType<NamedIconProps>;

  export interface PageContentBlockProps {
    title?: string;
    className?: string;
    children?: React.ReactNode;
  }

  export const PageContentBlock: React.ComponentType<PageContentBlockProps>;

  export interface PageHeadingProps {
    title: React.ReactNode;
    description?: React.ReactNode;
    actions?: React.ReactNode;
    className?: string;
  }

  export const PageHeading: React.ComponentType<PageHeadingProps>;

  export interface DialogProps {
    open: boolean;
    onClose: () => void;
    title?: React.ReactNode;
    description?: React.ReactNode;
    hideCloseIcon?: boolean;
    preventExternalClose?: boolean;
    children?: React.ReactNode;
  }

  interface DialogConfirmProps extends Omit<DialogProps, 'children'> {
    children?: React.ReactNode;
    confirm?: string;
    pending?: boolean;
    onConfirmed: (event: React.MouseEvent<HTMLButtonElement>) => void;
  }

  export type DialogComponent = React.ComponentType<DialogProps> & {
    Footer: React.ComponentType<{ children: React.ReactNode }>;
    Confirm: React.ComponentType<DialogConfirmProps>;
  };

  export const Dialog: DialogComponent;
}
