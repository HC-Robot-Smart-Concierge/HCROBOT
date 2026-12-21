import React, { lazy, Suspense } from 'react';

const AdminLidarPage = lazy(() => import('../AdminLidarPage').then((m) => ({ default: m.AdminLidarPage })));
const AdminPhoneCameraTab = lazy(() => import('./AdminPhoneCameraTab').then((m) => ({ default: m.AdminPhoneCameraTab })));

export const AdminRobotControlTab = ({ currentUser, subTabProp = 'lidar' }) => (
  <Suspense fallback={null}>
    {subTabProp === 'phone_camera'
      ? <AdminPhoneCameraTab currentUser={currentUser} />
      : <AdminLidarPage currentUser={currentUser} initialView={subTabProp === 'camera' ? 'camera' : 'slam'} robotId="RC-001" />}
  </Suspense>
);
