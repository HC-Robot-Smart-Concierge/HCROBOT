import { AdminLidarPage } from '../AdminLidarPage';
import { AdminPhoneCameraTab } from './AdminPhoneCameraTab';

export const AdminRobotControlTab = ({ currentUser, subTabProp = 'lidar' }) => (
  subTabProp === 'phone_camera'
    ? <AdminPhoneCameraTab currentUser={currentUser} />
    : <AdminLidarPage currentUser={currentUser} initialView={subTabProp === 'camera' ? 'camera' : 'slam'} robotId="RC-001" />
);
