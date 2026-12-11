import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @IsEmail({}, { message: 'Enter a valid email address.' })
  email: string;

  @IsString()
  @MinLength(1, { message: 'Enter your password.' })
  password: string;
}

/** Staff sign in with their email or their WhatsApp number. */
export class StaffLoginDto {
  @IsString()
  @MinLength(3, { message: 'Enter your email or WhatsApp number.' })
  @MaxLength(120)
  email: string;

  @IsString()
  @MinLength(1, { message: 'Enter your password.' })
  password: string;
}

export class RegisterCustomerDto {
  @IsString()
  @MinLength(1, { message: 'Enter your first name.' })
  @MaxLength(60)
  firstName: string;

  @IsString()
  @MaxLength(60)
  lastName: string;

  /** With the country code ("+91 9847527321"); checked in the service (India: 10-digit mobile). */
  @IsString()
  @MinLength(1, { message: 'Enter your phone number.' })
  @MaxLength(24)
  phone: string;

  @IsEmail({}, { message: 'Enter a valid email address.' })
  email: string;

  /** Required: customers must be 18 or older. */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Enter your date of birth.' })
  dob: string;

  @IsString()
  @MinLength(6, { message: 'Use at least 6 characters for the password.' })
  @MaxLength(100)
  password: string;

  /** A friend's code (e.g. KG1001) or a partner code, if someone referred this customer. */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  referralCode?: string;
}

export class AcceptInviteDto {
  @IsString()
  @MinLength(8, { message: 'Use at least 8 characters for the password.' })
  @MaxLength(100)
  password: string;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(1, { message: 'Enter your current password.' })
  currentPassword: string;

  @IsString()
  @MinLength(8, { message: 'Use at least 8 characters for the new password.' })
  @MaxLength(100)
  newPassword: string;
}
