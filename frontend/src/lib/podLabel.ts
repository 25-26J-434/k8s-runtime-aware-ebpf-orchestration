// Short, readable pod names for the topology map.

// Kubernetes builds generated suffixes from this alphabet only. Having no vowels,
// it rarely matches a real word, so meaningful name parts are kept.
const C = '[bcdfghjklmnpqrstvwxz2456789]';
const DEPLOYMENT_SUFFIX = new RegExp(`-${C}{6,10}-${C}{5}$`);
const GENERATED_SUFFIX = new RegExp(`-${C}{5}$`);

/** "payment-7d9f8b6c5d-x2k4q" becomes "payment". StatefulSet names such as "mongo-0" are kept. */
export function workloadName(podName: string): string {
    const base = podName.replace(DEPLOYMENT_SUFFIX, '');
    return base !== podName ? base : podName.replace(GENERATED_SUFFIX, '');
}

/** Numbers replicas of a workload. A pod keeps its number for as long as it exists. */
export class PodLabeler {
    private numbers = new Map<string, number>();

    label(pods: { id: string; name: string; namespace: string }[]): Map<string, string> {
        const groups = new Map<string, typeof pods>();
        pods.forEach((p) => {
            const key = `${p.namespace}/${workloadName(p.name)}`;
            groups.set(key, [...(groups.get(key) ?? []), p]);
        });

        const live = new Set(pods.map((p) => p.id));
        for (const id of [...this.numbers.keys()]) if (!live.has(id)) this.numbers.delete(id);

        const labels = new Map<string, string>();
        groups.forEach((list) => {
            const used = new Set(list.map((p) => this.numbers.get(p.id)));
            [...list].sort((a, b) => a.name.localeCompare(b.name)).forEach((p) => {
                if (this.numbers.has(p.id)) return;
                let n = 1;
                while (used.has(n)) n++;
                used.add(n);
                this.numbers.set(p.id, n);
            });
            list.forEach((p) => {
                const base = workloadName(p.name);
                const short = base.length > 16 ? `${base.slice(0, 15)}…` : base;
                labels.set(p.id, list.length > 1 ? `${short} #${this.numbers.get(p.id)}` : short);
            });
        });
        return labels;
    }
}
