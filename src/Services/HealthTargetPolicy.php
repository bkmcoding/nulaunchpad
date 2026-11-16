<?php

namespace NuLaunchpad\Services;

use InvalidArgumentException;

final class HealthTargetPolicy
{
    public function __construct(private readonly bool $allowPrivateTargets)
    {
    }

    /**
     * Resolve a stored health URL to one pinned IP address.
     *
     * @throws InvalidArgumentException
     */
    public function resolve(string $url, bool $allowPrivateTarget): HealthTarget
    {
        $parts = parse_url($url);

        if (!is_array($parts)) {
            throw new InvalidArgumentException('The health URL is malformed.');
        }

        $scheme = strtolower((string) ($parts['scheme'] ?? ''));

        if (!in_array($scheme, ['http', 'https'], true)) {
            throw new InvalidArgumentException('The health URL must use HTTP or HTTPS.');
        }

        if (isset($parts['user']) || isset($parts['pass'])) {
            throw new InvalidArgumentException('The health URL must not contain credentials.');
        }

        $host = trim((string) ($parts['host'] ?? ''), '[]');

        if ($host === '') {
            throw new InvalidArgumentException('The health URL must include a host.');
        }

        $port = (int) ($parts['port'] ?? ($scheme === 'https' ? 443 : 80));

        if ($port < 1 || $port > 65535) {
            throw new InvalidArgumentException('The health URL has an invalid port.');
        }

        $addresses = $this->resolveHost($host);

        if ($addresses === []) {
            throw new InvalidArgumentException('The health host could not be resolved.');
        }

        foreach ($addresses as $address) {
            if ($this->isAllowed($address, $this->allowPrivateTargets && $allowPrivateTarget)) {
                return new HealthTarget($url, $host, $port, $address);
            }
        }

        if ($this->isPrivateAddress($addresses[0]) && !$this->allowPrivateTargets) {
            throw new InvalidArgumentException('Private health targets are disabled by the administrator.');
        }

        if ($this->isPrivateAddress($addresses[0])) {
            throw new InvalidArgumentException('This service has not opted in to private health targets.');
        }

        throw new InvalidArgumentException('The health target resolves to a blocked address.');
    }

    /**
     * @return list<string>
     */
    private function resolveHost(string $host): array
    {
        if (filter_var($host, FILTER_VALIDATE_IP)) {
            return [$host];
        }

        $addresses = @gethostbynamel($host) ?: [];

        $records = @dns_get_record($host, DNS_AAAA) ?: [];

        foreach ($records as $record) {
            if (isset($record['ipv6']) && filter_var($record['ipv6'], FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
                $addresses[] = $record['ipv6'];
            }
        }

        return array_values(array_unique(array_filter(
            $addresses,
            fn (string $address) => filter_var($address, FILTER_VALIDATE_IP) !== false
        )));
    }

    private function isAllowed(string $address, bool $allowPrivate): bool
    {
        $lower = strtolower($address);

        if (str_starts_with($lower, '::ffff:')) {
            return $this->isAllowed(substr($lower, 7), $allowPrivate);
        }

        if (filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
            if ($this->inCidr($address, [
                '0.0.0.0/8',
                '127.0.0.0/8',
                '169.254.0.0/16',
                '224.0.0.0/4',
                '240.0.0.0/4',
            ])) {
                return false;
            }

            if ($this->inCidr($address, [
                '10.0.0.0/8',
                '100.64.0.0/10',
                '172.16.0.0/12',
                '192.168.0.0/16',
            ])) {
                return $allowPrivate;
            }

            return filter_var(
                $address,
                FILTER_VALIDATE_IP,
                FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE
            ) !== false;
        }

        if (filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
            if ($this->inCidr($address, [
                '::/128',
                '::1/128',
                'fe80::/10',
                'ff00::/8',
                '2001:db8::/32',
            ])) {
                return false;
            }

            if ($this->inCidr($address, ['fc00::/7'])) {
                return $allowPrivate;
            }

            return filter_var(
                $address,
                FILTER_VALIDATE_IP,
                FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE
            ) !== false;
        }

        return false;
    }

    private function isPrivateAddress(string $address): bool
    {
        return $this->isAllowed($address, true) && !$this->isAllowed($address, false);
    }

    /**
     * @param list<string> $cidrs
     */
    private function inCidr(string $address, array $cidrs): bool
    {
        $packedAddress = inet_pton($address);

        if ($packedAddress === false) {
            return false;
        }

        foreach ($cidrs as $cidr) {
            [$subnet, $bits] = explode('/', $cidr, 2);
            $packedSubnet = inet_pton($subnet);

            if ($packedSubnet === false || strlen($packedAddress) !== strlen($packedSubnet)) {
                continue;
            }

            $bits = (int) $bits;
            $wholeBytes = intdiv($bits, 8);
            $remainingBits = $bits % 8;

            if ($wholeBytes > 0 && substr($packedAddress, 0, $wholeBytes) !== substr($packedSubnet, 0, $wholeBytes)) {
                continue;
            }

            if ($remainingBits === 0) {
                return true;
            }

            $mask = (0xFF << (8 - $remainingBits)) & 0xFF;

            if ((ord($packedAddress[$wholeBytes]) & $mask) === (ord($packedSubnet[$wholeBytes]) & $mask)) {
                return true;
            }
        }

        return false;
    }
}
