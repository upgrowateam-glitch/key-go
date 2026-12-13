import { Body, Controller, Delete, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { CurrentUser, CustomerOnly, type AuthPayload } from '../auth/auth.decorators';
import { HoldsService } from '../domain/holds.service';

class HoldDto {
  @IsString() @MaxLength(80) vehicleId: string;
  @IsString() @MaxLength(10) pickupDate: string;
  @IsString() @MaxLength(12) pickupTime: string;
  @IsString() @MaxLength(10) returnDate: string;
  @IsString() @MaxLength(12) returnTime: string;
  @IsOptional() @IsBoolean() exact?: boolean;
}

/** Temporary holds while a customer books: the car is kept for them for 10 minutes per step (30 at most). */
@ApiTags('customer')
@ApiBearerAuth()
@CustomerOnly()
@Controller('me/holds')
export class HoldsController {
  constructor(private readonly holds: HoldsService) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: 'Temporarily reserve a car like this one for the dates (409 when none is free)' })
  acquire(@CurrentUser() me: AuthPayload, @Body() body: HoldDto) {
    return this.holds.acquire(me.sub, body);
  }

  @Post(':id/refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Keep the reservation for another 10 minutes (410 when it has ended)' })
  refresh(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    return this.holds.refresh(me.sub, id);
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'Give the car back (the customer went back or left)' })
  release(@CurrentUser() me: AuthPayload, @Param('id') id: string) {
    return this.holds.release(me.sub, id);
  }
}
