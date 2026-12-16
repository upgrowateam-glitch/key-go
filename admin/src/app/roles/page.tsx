'use client';

import { SectionPage } from '../../components/portal/SectionPage';
import UsersRolesTab from '../../features/settings/UsersRolesTab';
import PermissionsTab from '../../features/settings/PermissionsTab';

/** System → Roles & Permissions: staff logins and what each role may do (moved out of Settings). */
export default function RolesPage() {
  return (
    <SectionPage
      section="roles"
      tabs={{
        'users-and-roles': UsersRolesTab,
        permissions: PermissionsTab,
      }}
    />
  );
}
