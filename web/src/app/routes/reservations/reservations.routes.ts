import { Routes } from '@angular/router';
import { ReservationListDataService } from './reservation-list/reservation-list.data-service';
import { ReservationEditDataService } from './reservation-edit/reservation-edit.data-service';
import { environment } from '../../../environments/environment';
import { requireAllPermissions, requireAnyPermission } from '../../../lib/authz/permission.guard';
import { Permissions } from '../../../lib/authz/permissions';
import { resolvePermissions } from '../../../lib/authz/permission.resolver';

export const RESERVATIONS_ROUTES: Routes = [
  {
    path: '',
    canActivate: [requireAllPermissions(Permissions.RESERVATIONS_READ)],
    resolve: {
      permissions: resolvePermissions(Permissions.RESERVATIONS_CREATE, Permissions.RESERVATIONS_UPDATE, Permissions.RESERVATIONS_DELETE),
    },
    loadComponent: () =>
      import('./reservation-list/reservation-list.component').then(
        (m) => m.ReservationListComponent,
      ),
    providers: [{ provide: ReservationListDataService, useClass: environment.dataServices.reservationList }],
  },
  {
    path: ':reservationId',
    canActivate: [requireAnyPermission(Permissions.RESERVATIONS_READ, Permissions.RESERVATIONS_UPDATE)],
    resolve: {
      permissions: resolvePermissions(Permissions.RESERVATIONS_UPDATE, Permissions.RESERVATIONS_DELETE),
    },
    loadComponent: () =>
      import('./reservation-edit/reservation-edit.component').then(
        (m) => m.ReservationEditComponent,
      ),
    providers: [{ provide: ReservationEditDataService, useClass: environment.dataServices.reservationEdit }],
  },
];
