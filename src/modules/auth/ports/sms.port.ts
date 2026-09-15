export const SMS_PORT = Symbol("SmsPort");

export interface SmsPort {
  sendOtp(phone: string, code: string): Promise<void>;
}
