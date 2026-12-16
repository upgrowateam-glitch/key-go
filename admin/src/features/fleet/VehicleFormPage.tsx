import { useRouter } from '@/shims/expo-router';
import { useParams } from 'next/navigation';
import React from 'react';
import { Screen, PageHeader } from '../../components/kit';
import { ResourceState } from '../../components/portal/ResourceState';
import { useApp } from '../../context/AppContext';
import { categoryOf, loadFleetExtras } from '../../services/fleet';
import { useResource } from '../../services/mockClient';
import { VehicleForm } from './VehicleForm';

/** Add vehicle (/fleet/new) and Edit vehicle (/fleet/<id>/edit) as full pages. */
export default function VehicleFormPage() {
  const router = useRouter();
  const params = useParams();
  const id = params?.id ? decodeURIComponent(String(params.id)) : '';
  const { vehicles } = useApp();
  const extras = useResource(loadFleetExtras);
  const vehicle = id ? vehicles.find((v) => v.id === id) : undefined;
  const back = () => router.replace((id ? `/fleet/${encodeURIComponent(id)}` : '/fleet') as never);

  if (!extras.data) {
    return (
      <Screen>
        <PageHeader title={id ? 'Edit vehicle' : 'Add vehicle'} back={back} />
        <ResourceState loading={extras.loading} error={extras.error} onRetry={extras.reload} />
      </Screen>
    );
  }
  if (id && !vehicle) {
    return (
      <Screen>
        <PageHeader title="Vehicle not found" back={() => router.replace('/fleet' as never)} />
      </Screen>
    );
  }
  return <VehicleForm asPage key={vehicle?.id ?? 'new'} vehicle={vehicle} category={vehicle ? categoryOf(extras.data, vehicle.id) : undefined} onClose={back} onSaved={() => undefined} />;
}
