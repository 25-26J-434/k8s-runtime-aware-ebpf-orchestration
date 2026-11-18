import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NetworkTopology } from '../components/NetworkTopology';

// Scoped like the Health page: the pod restart hook and health stream are TanStack Query resources.
const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: 5000, retry: 1, refetchOnWindowFocus: false } },
});

export function Topology() {
    return (
        <QueryClientProvider client={queryClient}>
            <NetworkTopology />
        </QueryClientProvider>
    );
}
