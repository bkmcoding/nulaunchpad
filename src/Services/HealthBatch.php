<?php

namespace NuLaunchpad\Services;

final class HealthBatch
{
    /**
     * Select the next capped probe batch from a normalized rotation cursor.
     *
     * @template T
     * @param iterable<T> $services
     * @return array{checked: list<T>, omitted: list<T>, next: int}
     */
    public static function page(iterable $services, int $offset, int $limit): array
    {
        $items = is_array($services)
            ? array_values($services)
            : iterator_to_array($services, false);
        $total = count($items);

        if ($total === 0) {
            return ['checked' => [], 'omitted' => [], 'next' => 0];
        }

        $offset = (($offset % $total) + $total) % $total;
        $checked = [];
        $omitted = [];

        for ($index = 0; $index < $total; $index++) {
            $service = $items[($offset + $index) % $total];

            if ($index < $limit) {
                $checked[] = $service;
            } else {
                $omitted[] = $service;
            }
        }

        return [
            'checked' => $checked,
            'omitted' => $omitted,
            'next' => ($offset + count($checked)) % $total,
        ];
    }
}
