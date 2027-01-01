// GENERATED — do not edit by hand. Run `node ../scripts/gen-fields.mjs`
// (or `npm run build` in client/) to regenerate from the server's zod
// request schemas. This is the standalone replacement for the space SDK's
// `actionFields<typeof Actions>()` macro: the DOM props (name, type,
// required, minLength, ...) for every action's request fields, used by
// App.tsx to spread onto its form inputs.
export const FIELDS: Record<string, any> = {
  "getSupabaseSettings": {},
  "saveSupabaseKey": {
    "key": {
      "name": "key"
    },
    "token": {
      "name": "token"
    }
  },
  "getHitPaySettings": {
    "token": {
      "name": "token"
    }
  },
  "saveHitPaySettings": {
    "token": {
      "name": "token"
    },
    "apiKey": {
      "name": "apiKey"
    },
    "salt": {
      "name": "salt"
    }
  },
  "removeHitPaySettings": {
    "token": {
      "name": "token"
    }
  },
  "searchAddress": {
    "query": {
      "name": "query"
    }
  },
  "reverseGeocode": {
    "lat": {
      "name": "lat",
      "type": "number",
      "step": "any",
      "required": true
    },
    "lng": {
      "name": "lng",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "getQuote": {
    "pickup": {
      "address": {
        "name": "address"
      },
      "lat": {
        "name": "lat",
        "type": "number",
        "step": "any"
      },
      "lng": {
        "name": "lng",
        "type": "number",
        "step": "any"
      },
      "unit": {
        "name": "unit"
      }
    },
    "stops": {
      "address": {
        "name": "address"
      },
      "lat": {
        "name": "lat",
        "type": "number",
        "step": "any"
      },
      "lng": {
        "name": "lng",
        "type": "number",
        "step": "any"
      },
      "unit": {
        "name": "unit"
      }
    },
    "dropoff": {
      "address": {
        "name": "address"
      },
      "lat": {
        "name": "lat",
        "type": "number",
        "step": "any"
      },
      "lng": {
        "name": "lng",
        "type": "number",
        "step": "any"
      },
      "unit": {
        "name": "unit"
      }
    },
    "vehicle": {
      "name": "vehicle"
    },
    "addons": {
      "name": "addons"
    },
    "speed": {
      "name": "speed"
    },
    "promoCode": {
      "name": "promoCode"
    }
  },
  "createOrder": {
    "pickup": {
      "address": {
        "name": "address"
      },
      "lat": {
        "name": "lat",
        "type": "number",
        "step": "any"
      },
      "lng": {
        "name": "lng",
        "type": "number",
        "step": "any"
      },
      "unit": {
        "name": "unit"
      }
    },
    "stops": {
      "address": {
        "name": "address"
      },
      "lat": {
        "name": "lat",
        "type": "number",
        "step": "any"
      },
      "lng": {
        "name": "lng",
        "type": "number",
        "step": "any"
      },
      "unit": {
        "name": "unit"
      }
    },
    "dropoff": {
      "address": {
        "name": "address"
      },
      "lat": {
        "name": "lat",
        "type": "number",
        "step": "any"
      },
      "lng": {
        "name": "lng",
        "type": "number",
        "step": "any"
      },
      "unit": {
        "name": "unit"
      }
    },
    "vehicle": {
      "name": "vehicle"
    },
    "addons": {
      "name": "addons"
    },
    "speed": {
      "name": "speed"
    },
    "promoCode": {
      "name": "promoCode"
    },
    "itemType": {
      "name": "itemType"
    },
    "itemWeight": {
      "name": "itemWeight"
    },
    "notes": {
      "name": "notes"
    },
    "senderName": {
      "name": "senderName"
    },
    "senderPhone": {
      "name": "senderPhone"
    },
    "recipientName": {
      "name": "recipientName"
    },
    "recipientPhone": {
      "name": "recipientPhone"
    },
    "paymentMethod": {
      "name": "paymentMethod"
    },
    "cardName": {
      "name": "cardName"
    },
    "cardNumber": {
      "name": "cardNumber"
    },
    "cardExpiry": {
      "name": "cardExpiry"
    },
    "cardCvc": {
      "name": "cardCvc"
    },
    "scheduleType": {
      "name": "scheduleType"
    },
    "scheduledAt": {
      "name": "scheduledAt"
    },
    "customerToken": {
      "name": "customerToken"
    }
  },
  "getPaymentGatewayStatus": {},
  "startHitPayPayment": {
    "pickup": {
      "address": {
        "name": "address"
      },
      "lat": {
        "name": "lat",
        "type": "number",
        "step": "any"
      },
      "lng": {
        "name": "lng",
        "type": "number",
        "step": "any"
      },
      "unit": {
        "name": "unit"
      }
    },
    "stops": {
      "address": {
        "name": "address"
      },
      "lat": {
        "name": "lat",
        "type": "number",
        "step": "any"
      },
      "lng": {
        "name": "lng",
        "type": "number",
        "step": "any"
      },
      "unit": {
        "name": "unit"
      }
    },
    "dropoff": {
      "address": {
        "name": "address"
      },
      "lat": {
        "name": "lat",
        "type": "number",
        "step": "any"
      },
      "lng": {
        "name": "lng",
        "type": "number",
        "step": "any"
      },
      "unit": {
        "name": "unit"
      }
    },
    "vehicle": {
      "name": "vehicle"
    },
    "addons": {
      "name": "addons"
    },
    "speed": {
      "name": "speed"
    },
    "promoCode": {
      "name": "promoCode"
    },
    "itemType": {
      "name": "itemType"
    },
    "itemWeight": {
      "name": "itemWeight"
    },
    "notes": {
      "name": "notes"
    },
    "senderName": {
      "name": "senderName"
    },
    "senderPhone": {
      "name": "senderPhone"
    },
    "recipientName": {
      "name": "recipientName"
    },
    "recipientPhone": {
      "name": "recipientPhone"
    },
    "paymentMethod": {
      "name": "paymentMethod"
    },
    "cardName": {
      "name": "cardName"
    },
    "cardNumber": {
      "name": "cardNumber"
    },
    "cardExpiry": {
      "name": "cardExpiry"
    },
    "cardCvc": {
      "name": "cardCvc"
    },
    "scheduleType": {
      "name": "scheduleType"
    },
    "scheduledAt": {
      "name": "scheduledAt"
    },
    "customerToken": {
      "name": "customerToken"
    },
    "redirectUrl": {
      "name": "redirectUrl"
    }
  },
  "completeHitPayPayment": {
    "paymentRequestId": {
      "name": "paymentRequestId"
    },
    "customerToken": {
      "name": "customerToken"
    }
  },
  "listOrders": {
    "limit": {
      "name": "limit",
      "type": "number",
      "step": "any"
    }
  },
  "registerCustomer": {
    "name": {
      "name": "name"
    },
    "phone": {
      "name": "phone"
    },
    "email": {
      "name": "email"
    },
    "password": {
      "name": "password"
    }
  },
  "loginCustomer": {
    "loginId": {
      "name": "loginId"
    },
    "password": {
      "name": "password"
    }
  },
  "resetCustomerPassword": {
    "loginId": {
      "name": "loginId"
    },
    "newPassword": {
      "name": "newPassword"
    }
  },
  "logoutCustomer": {
    "token": {
      "name": "token"
    }
  },
  "listCustomerOrders": {
    "token": {
      "name": "token"
    },
    "limit": {
      "name": "limit",
      "type": "number",
      "step": "any"
    }
  },
  "cancelOrder": {
    "id": {
      "name": "id",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "acceptOrder": {
    "id": {
      "name": "id",
      "type": "number",
      "step": "any",
      "required": true
    },
    "driverName": {
      "name": "driverName"
    },
    "driverVehicle": {
      "name": "driverVehicle"
    },
    "driverPlate": {
      "name": "driverPlate"
    }
  },
  "updateDriverLocation": {
    "id": {
      "name": "id",
      "type": "number",
      "step": "any",
      "required": true
    },
    "lat": {
      "name": "lat",
      "type": "number",
      "step": "any",
      "required": true
    },
    "lng": {
      "name": "lng",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "uploadPickupPhoto": {
    "id": {
      "name": "id",
      "type": "number",
      "step": "any",
      "required": true
    },
    "dataBase64": {
      "name": "dataBase64"
    },
    "mimeType": {
      "name": "mimeType"
    }
  },
  "advanceOrder": {
    "id": {
      "name": "id",
      "type": "number",
      "step": "any",
      "required": true
    },
    "stage": {
      "name": "stage"
    }
  },
  "uploadDeliveryPhoto": {
    "id": {
      "name": "id",
      "type": "number",
      "step": "any",
      "required": true
    },
    "dataBase64": {
      "name": "dataBase64"
    },
    "mimeType": {
      "name": "mimeType"
    }
  },
  "driverCancelOrder": {
    "id": {
      "name": "id",
      "type": "number",
      "step": "any",
      "required": true
    },
    "reason": {
      "name": "reason"
    }
  },
  "listMessages": {
    "orderId": {
      "name": "orderId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "sendMessage": {
    "orderId": {
      "name": "orderId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "sender": {
      "name": "sender"
    },
    "body": {
      "name": "body"
    }
  },
  "registerDriver": {
    "name": {
      "name": "name"
    },
    "surname": {
      "name": "surname"
    },
    "gender": {
      "name": "gender"
    },
    "dateOfBirth": {
      "name": "dateOfBirth"
    },
    "email": {
      "name": "email"
    },
    "phone": {
      "name": "phone"
    },
    "homeAddress": {
      "name": "homeAddress"
    },
    "postalCode": {
      "name": "postalCode"
    },
    "nric": {
      "name": "nric"
    },
    "referralCode": {
      "name": "referralCode"
    },
    "referredBy": {
      "name": "referredBy"
    },
    "vehicle": {
      "name": "vehicle"
    },
    "plate": {
      "name": "plate"
    },
    "licenceClasses": {
      "name": "licenceClasses"
    },
    "jobType": {
      "name": "jobType"
    },
    "bankName": {
      "name": "bankName"
    },
    "bankAccount": {
      "name": "bankAccount"
    },
    "password": {
      "name": "password"
    },
    "subagentCode": {
      "name": "subagentCode"
    }
  },
  "updateDriverBankDetails": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "bankName": {
      "name": "bankName"
    },
    "bankAccount": {
      "name": "bankAccount"
    }
  },
  "requestProfileChange": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "message": {
      "name": "message"
    }
  },
  "loginDriver": {
    "loginId": {
      "name": "loginId"
    },
    "password": {
      "name": "password"
    }
  },
  "resetDriverPassword": {
    "phone": {
      "name": "phone"
    },
    "newPassword": {
      "name": "newPassword"
    }
  },
  "setDriverDuty": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "onDuty": {
      "name": "onDuty"
    }
  },
  "saveDriverDutyLocation": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "lat": {
      "name": "lat",
      "type": "number",
      "step": "any",
      "required": true
    },
    "lng": {
      "name": "lng",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "getDriverAccount": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "token": {
      "name": "token"
    }
  },
  "setDriverJobTypes": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "enabled": {
      "name": "enabled"
    }
  },
  "getDriverPickupDistance": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "saveDriverPickupDistance": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "choice": {
      "name": "choice"
    }
  },
  "getDriverDestination": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "saveDriverDestination": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "address": {
      "name": "address"
    },
    "lat": {
      "name": "lat",
      "type": "number",
      "step": "any"
    },
    "lng": {
      "name": "lng",
      "type": "number",
      "step": "any"
    }
  },
  "getDriverWallet": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "getDriverStatements": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "requestWithdrawal": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "amountCents": {
      "name": "amountCents",
      "type": "number",
      "step": "any",
      "required": true
    },
    "bankName": {
      "name": "bankName"
    },
    "bankAccount": {
      "name": "bankAccount"
    }
  },
  "decideWithdrawal": {
    "token": {
      "name": "token"
    },
    "id": {
      "name": "id",
      "type": "number",
      "step": "any",
      "required": true
    },
    "decision": {
      "name": "decision"
    }
  },
  "approvePayout": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "registerSubagent": {
    "username": {
      "name": "username"
    },
    "name": {
      "name": "name"
    },
    "surname": {
      "name": "surname"
    },
    "gender": {
      "name": "gender"
    },
    "dateOfBirth": {
      "name": "dateOfBirth"
    },
    "email": {
      "name": "email"
    },
    "phone": {
      "name": "phone"
    },
    "homeAddress": {
      "name": "homeAddress"
    },
    "postalCode": {
      "name": "postalCode"
    },
    "nric": {
      "name": "nric"
    },
    "referralCode": {
      "name": "referralCode"
    },
    "referredBy": {
      "name": "referredBy"
    },
    "vehicle": {
      "name": "vehicle"
    },
    "plate": {
      "name": "plate"
    },
    "licenceClasses": {
      "name": "licenceClasses"
    },
    "jobType": {
      "name": "jobType"
    },
    "bankName": {
      "name": "bankName"
    },
    "bankAccount": {
      "name": "bankAccount"
    },
    "password": {
      "name": "password"
    }
  },
  "updateSubagentProfile": {
    "token": {
      "name": "token"
    },
    "name": {
      "name": "name"
    },
    "surname": {
      "name": "surname"
    },
    "gender": {
      "name": "gender"
    },
    "dateOfBirth": {
      "name": "dateOfBirth"
    },
    "email": {
      "name": "email"
    },
    "phone": {
      "name": "phone"
    },
    "homeAddress": {
      "name": "homeAddress"
    },
    "postalCode": {
      "name": "postalCode"
    },
    "nric": {
      "name": "nric"
    },
    "referralCode": {
      "name": "referralCode"
    },
    "referredBy": {
      "name": "referredBy"
    },
    "vehicle": {
      "name": "vehicle"
    },
    "plate": {
      "name": "plate"
    },
    "licenceClasses": {
      "name": "licenceClasses"
    },
    "jobType": {
      "name": "jobType"
    },
    "bankName": {
      "name": "bankName"
    },
    "bankAccount": {
      "name": "bankAccount"
    }
  },
  "loginSubagent": {
    "loginId": {
      "name": "loginId"
    },
    "password": {
      "name": "password"
    }
  },
  "resetSubagentPassword": {
    "loginId": {
      "name": "loginId"
    },
    "newPassword": {
      "name": "newPassword"
    }
  },
  "logoutSubagent": {
    "token": {
      "name": "token"
    }
  },
  "deleteSubagentAccount": {
    "token": {
      "name": "token"
    },
    "password": {
      "name": "password"
    }
  },
  "getSubagentOverview": {
    "token": {
      "name": "token"
    }
  },
  "getAdminFeedback": {
    "token": {
      "name": "token"
    }
  },
  "getSubagentFeedback": {
    "token": {
      "name": "token"
    }
  },
  "subagentAddDriver": {
    "token": {
      "name": "token"
    },
    "name": {
      "name": "name"
    },
    "surname": {
      "name": "surname"
    },
    "gender": {
      "name": "gender"
    },
    "dateOfBirth": {
      "name": "dateOfBirth"
    },
    "email": {
      "name": "email"
    },
    "phone": {
      "name": "phone"
    },
    "homeAddress": {
      "name": "homeAddress"
    },
    "postalCode": {
      "name": "postalCode"
    },
    "nric": {
      "name": "nric"
    },
    "referralCode": {
      "name": "referralCode"
    },
    "referredBy": {
      "name": "referredBy"
    },
    "vehicle": {
      "name": "vehicle"
    },
    "plate": {
      "name": "plate"
    },
    "licenceClasses": {
      "name": "licenceClasses"
    },
    "jobType": {
      "name": "jobType"
    },
    "bankName": {
      "name": "bankName"
    },
    "bankAccount": {
      "name": "bankAccount"
    },
    "password": {
      "name": "password"
    }
  },
  "subagentSetDriverJobTypeUnlocks": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "unlocked": {
      "name": "unlocked"
    }
  },
  "adminStatus": {},
  "setupAdmin": {
    "username": {
      "name": "username"
    },
    "password": {
      "name": "password"
    }
  },
  "loginAdmin": {
    "loginId": {
      "name": "loginId"
    },
    "password": {
      "name": "password"
    }
  },
  "resetAdminPassword": {
    "loginId": {
      "name": "loginId"
    },
    "newPassword": {
      "name": "newPassword"
    }
  },
  "updateAdminCredentials": {
    "token": {
      "name": "token"
    },
    "currentPassword": {
      "name": "currentPassword"
    },
    "newUsername": {
      "name": "newUsername"
    },
    "newPassword": {
      "name": "newPassword"
    }
  },
  "listAdminAccounts": {
    "token": {
      "name": "token"
    }
  },
  "addAdminAccount": {
    "token": {
      "name": "token"
    },
    "email": {
      "name": "email"
    },
    "password": {
      "name": "password"
    }
  },
  "logoutAdmin": {
    "token": {
      "name": "token"
    }
  },
  "getAdminOverview": {
    "token": {
      "name": "token"
    }
  },
  "getAdminDriverLocations": {
    "token": {
      "name": "token"
    }
  },
  "adminSetDriverLocation": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "lat": {
      "name": "lat",
      "type": "number",
      "step": "any",
      "required": true
    },
    "lng": {
      "name": "lng",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "setSubagentPermissions": {
    "token": {
      "name": "token"
    },
    "subagentId": {
      "name": "subagentId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "permissions": {
      "name": "permissions"
    }
  },
  "setDriverJobTypeUnlocks": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "unlocked": {
      "name": "unlocked"
    }
  },
  "adminAssignDriverSubagent": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "subagentId": {
      "name": "subagentId",
      "type": "number",
      "step": "any"
    }
  },
  "adminApproveDriver": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "adminImportDrivers": {
    "token": {
      "name": "token"
    },
    "rows": {
      "full_name": {
        "name": "full_name"
      },
      "phone": {
        "name": "phone"
      },
      "email": {
        "name": "email"
      },
      "plate_number": {
        "name": "plate_number"
      },
      "mode_of_transport": {
        "name": "mode_of_transport"
      }
    }
  },
  "adminRejectDriver": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "adminDeleteDriver": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "adminDriverDocuments": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "adminUploadDriverDocument": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "docType": {
      "name": "docType"
    },
    "dataBase64": {
      "name": "dataBase64"
    }
  },
  "adminSuspendDriver": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "reason": {
      "name": "reason"
    }
  },
  "adminReinstateDriver": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "adminUpdateDriverProfile": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "name": {
      "name": "name"
    },
    "surname": {
      "name": "surname"
    },
    "gender": {
      "name": "gender"
    },
    "dateOfBirth": {
      "name": "dateOfBirth"
    },
    "email": {
      "name": "email"
    },
    "phone": {
      "name": "phone"
    },
    "homeAddress": {
      "name": "homeAddress"
    },
    "postalCode": {
      "name": "postalCode"
    },
    "nric": {
      "name": "nric"
    },
    "referralCode": {
      "name": "referralCode"
    },
    "referredBy": {
      "name": "referredBy"
    },
    "vehicle": {
      "name": "vehicle"
    },
    "plate": {
      "name": "plate"
    },
    "licenceClasses": {
      "name": "licenceClasses"
    },
    "jobType": {
      "name": "jobType"
    },
    "bankName": {
      "name": "bankName"
    },
    "bankAccount": {
      "name": "bankAccount"
    }
  },
  "decideProfileRequest": {
    "token": {
      "name": "token"
    },
    "requestId": {
      "name": "requestId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "force": {
      "name": "force"
    },
    "decision": {
      "name": "decision"
    }
  },
  "adminReassignOrder": {
    "token": {
      "name": "token"
    },
    "orderId": {
      "name": "orderId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "adminCancelOrder": {
    "token": {
      "name": "token"
    },
    "orderId": {
      "name": "orderId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "getCustomerAdminChat": {
    "token": {
      "name": "token"
    }
  },
  "sendCustomerAdminMessage": {
    "token": {
      "name": "token"
    },
    "body": {
      "name": "body"
    }
  },
  "getDriverAdminChat": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    }
  },
  "sendDriverAdminMessage": {
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "body": {
      "name": "body"
    },
    "photo": {
      "dataBase64": {
        "name": "dataBase64"
      },
      "mimeType": {
        "name": "mimeType"
      }
    }
  },
  "getAdminInbox": {
    "token": {
      "name": "token"
    }
  },
  "getAdminConversation": {
    "token": {
      "name": "token"
    },
    "conversationId": {
      "name": "conversationId"
    }
  },
  "adminReplyAdminChat": {
    "token": {
      "name": "token"
    },
    "conversationId": {
      "name": "conversationId"
    },
    "body": {
      "name": "body"
    }
  },
  "adminLeaveAdminChat": {
    "token": {
      "name": "token"
    },
    "conversationId": {
      "name": "conversationId"
    }
  },
  "setAiAdminReplies": {
    "token": {
      "name": "token"
    },
    "enabled": {
      "name": "enabled"
    }
  },
  "adminSetDriverCpf": {
    "token": {
      "name": "token"
    },
    "driverId": {
      "name": "driverId",
      "type": "number",
      "step": "any",
      "required": true
    },
    "dateOfBirth": {
      "name": "dateOfBirth"
    },
    "cpfOptIn": {
      "name": "cpfOptIn"
    }
  }
};
